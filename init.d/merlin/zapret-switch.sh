#!/bin/sh
# Switch between zapret1 (dpistart/dpistop) and zapret2 on Asuswrt-Merlin.
#
# Usage: zapret-switch.sh {z2|z1|off|status|apply|watchdog}
#   z2        make zapret2 the active bypass (stops zapret1)
#   z1        revert to zapret1 (stops zapret2)
#   off       stop both
#   status    show mode, processes, rules, last auto-revert
#   apply     (re)apply the current mode - called from /opt/bin/dpistart gate
#   watchdog  cron: in z2 mode, auto-revert to z1 after N consecutive failures
#
# zapret1 is never modified; it is started/stopped with its own dpistart/dpistop.

D=/jffs/addons/zapret2
Z2="$D/zapret2-merlin.sh"
MODEFILE="$D/mode"
REVERTED="$D/REVERTED"
FAILFILE=/tmp/zapret2-watchdog.fail
DPISTART=/opt/bin/dpistart
DPISTOP=/opt/bin/dpistop
CRON_ID=zapret2wd
WD_FAILS=3
# canaries: a normal site and a site that needs the bypass
CANARY_OK="https://www.google.com/generate_204 https://example.com/"
CANARY_BLOCKED="https://pornhub.com/"

log() { logger -t zapret-switch "$*"; echo "$*"; }

get_mode() { [ -f "$MODEFILE" ] && cat "$MODEFILE" || echo z1; }

# ZSW=1 makes the dpistart gate skip itself, preventing recursion
z1_start() { ZSW=1 "$DPISTART"; }
z1_stop()  { ZSW=1 "$DPISTOP"; }

cron_add() { cru a $CRON_ID "*/5 * * * * $D/zapret-switch.sh watchdog" 2>/dev/null; }
cron_del() { cru d $CRON_ID 2>/dev/null; }

apply()
{
	case "$(get_mode)" in
		z2)
			z1_stop >/dev/null 2>&1
			"$Z2" start
			cron_add
			# optional IP-block scanner (enable: touch $D/ipfix.enabled && ipfix-scan.sh cron-on)
			[ -f "$D/ipfix.enabled" ] && "$D/ipfix-scan.sh" cron-on >/dev/null 2>&1
			;;
		z1)
			cron_del
			"$Z2" stop >/dev/null 2>&1
			z1_start
			;;
		off)
			cron_del
			"$Z2" stop >/dev/null 2>&1
			z1_stop >/dev/null 2>&1
			;;
	esac
}

probe() { curl -s -o /dev/null -m 6 "$1"; }

watchdog()
{
	[ "$(get_mode)" = z2 ] || { rm -f $FAILFILE; return 0; }
	local bad=0 u
	for u in $CANARY_OK $CANARY_BLOCKED; do
		probe "$u" || { bad=1; echo "watchdog: canary failed: $u" | logger -t zapret-switch; }
	done
	if [ $bad = 0 ]; then
		rm -f $FAILFILE
		return 0
	fi
	local n=$(( $(cat $FAILFILE 2>/dev/null || echo 0) + 1 ))
	echo $n > $FAILFILE
	if [ $n -ge $WD_FAILS ]; then
		log "watchdog: $n consecutive failures, reverting to zapret1"
		date > "$REVERTED"
		echo z1 > "$MODEFILE"
		rm -f $FAILFILE
		apply
	fi
}

status()
{
	echo "mode: $(get_mode)"
	if [ -s "$Z2" ]; then "$Z2" status 2>&1 | head -1; fi
	if [ -f /tmp/NFQWSdpi.txt ] && kill -0 "$(cat /tmp/NFQWSdpi.txt)" 2>/dev/null; then
		echo "zapret1: running (pid $(cat /tmp/NFQWSdpi.txt))"
	else
		echo "zapret1: stopped"
	fi
	echo "NFQUEUE rules: $(iptables -t mangle -S | grep -c NFQUEUE)"
	cru l 2>/dev/null | grep -q $CRON_ID && echo "watchdog: scheduled" || echo "watchdog: not scheduled"
	[ -f "$REVERTED" ] && echo "LAST AUTO-REVERT: $(cat "$REVERTED")"
}

case "$1" in
	z2)    rm -f "$REVERTED"; echo z2 > "$MODEFILE"; apply ;;
	z1)    echo z1 > "$MODEFILE"; apply ;;
	off)   echo off > "$MODEFILE"; apply ;;
	apply) apply ;;
	watchdog) watchdog ;;
	status) status ;;
	*) echo "Usage: $0 {z2|z1|off|status|apply|watchdog}"; exit 1 ;;
esac
