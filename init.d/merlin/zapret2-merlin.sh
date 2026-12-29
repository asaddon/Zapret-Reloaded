#!/bin/sh
# zapret2 for Asuswrt-Merlin (Entware) - control script
#
# Usage: zapret2-merlin.sh {start|stop|restart|status|fwrules}
#
# - idempotent: safe to run repeatedly (firewall-start hook calls "fwrules")
# - uses its own iptables chain, queue number and fwmark so it can coexist
#   with a running zapret1 (queue 200 / mark 0x40000000) during migration
# - config: /jffs/addons/zapret2/config (created with defaults on first run)

ADDON_DIR=/jffs/addons/zapret2
# env overrides allow a second, isolated instance (used for strategy testing)
CONFIG="${ZAPRET2_CONFIG:-$ADDON_DIR/config}"
PIDFILE="${ZAPRET2_PID:-/tmp/nfqws2-merlin.pid}"
CHAIN="${ZAPRET2_CHAIN:-ZAPRET2}"

write_default_config()
{
	mkdir -p "$ADDON_DIR"
	cat >"$CONFIG" <<'EOF'
# zapret2 on Merlin - settings
ZAPRET_DIR=$ADDON_DIR/engine
QNUM=300
DESYNC_MARK=0x60000000
# empty = autodetect from nvram (ppp0 for PPPoE, else wan0 ifname)
WAN_IF=
PORTS_TCP=80,443
# number of initial packets per connection to queue
PKT_OUT=8
PKT_IN=8
# hostnames that must never be touched (one per line), optional
HOSTLIST_EXCLUDE="$ADDON_DIR/hosts-exclude.txt"
# test mode: set to an IP (router WAN IP for router-local traffic, or a LAN client IP) to desync ONLY traffic from/to it.
# rules are then inserted BEFORE other bypass rules (e.g. zapret1) so they take effect.
# empty = whole network, rules appended
SCOPE_IP=
# nfqws2 desync options. default = fake packets with TTL 5 for TLS and HTTP (tuned on FlashFiber, PK).
# Other ISPs: use the installer menu > 'Find best strategy' to scan for one that works for you.
NFQWS2_STRATEGY='--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_ttl=5 --payload=http_req --lua-desync=fake:blob=fake_default_http:ip_ttl=5'
EOF
}

load_config()
{
	[ -f "$CONFIG" ] || write_default_config
	. "$CONFIG"
	NFQWS2="$ZAPRET_DIR/nfq2/nfqws2"
	[ -x "$NFQWS2" ] || NFQWS2="$ZAPRET_DIR/binaries/linux-arm/nfqws2"
	if [ -z "$WAN_IF" ]; then
		WAN_IF=$(nvram get wan0_pppoe_ifname 2>/dev/null)
		[ -n "$WAN_IF" ] || WAN_IF=$(nvram get wan0_ifname 2>/dev/null)
	fi
}

log() { logger -t zapret2 "$*"; echo "$*"; }

ipt() { iptables -t mangle "$@"; }

fw_remove()
{
	# detach hooks, then flush and delete our chain
	# delete by rule number so it works regardless of scope options
	local t n
	for t in POSTROUTING INPUT FORWARD; do
		while n=$(ipt -L $t --line-numbers -n 2>/dev/null | awk -v c="$CHAIN_OUT|$CHAIN_IN" '$2 ~ "^("c")$" {print $1; exit}'); [ -n "$n" ]; do
			ipt -D $t "$n" || break
		done
	done
	for c in $CHAIN_OUT $CHAIN_IN; do
		ipt -F $c 2>/dev/null
		ipt -X $c 2>/dev/null
	done
}

fw_add()
{
	[ -n "$WAN_IF" ] || { log "cannot determine WAN interface"; return 1; }
	fw_remove
	ipt -N $CHAIN_OUT && ipt -N $CHAIN_IN || return 1
	ipt -A $CHAIN_OUT -p tcp -m multiport --dports "$PORTS_TCP" \
		-m connbytes --connbytes 1:"$PKT_OUT" --connbytes-mode packets --connbytes-dir original \
		-m mark ! --mark "$DESYNC_MARK"/"$DESYNC_MARK" \
		-j NFQUEUE --queue-num "$QNUM" --queue-bypass
	ipt -A $CHAIN_IN -p tcp -m multiport --sports "$PORTS_TCP" \
		-m connbytes --connbytes 1:"$PKT_IN" --connbytes-mode packets --connbytes-dir reply \
		-j NFQUEUE --queue-num "$QNUM" --queue-bypass
	if [ -n "$SCOPE_IP" ]; then
		ipt -I POSTROUTING 1 -o "$WAN_IF" -s "$SCOPE_IP" -p tcp -j $CHAIN_OUT
		ipt -I INPUT 1 -i "$WAN_IF" -d "$SCOPE_IP" -p tcp -j $CHAIN_IN
		ipt -I FORWARD 1 -i "$WAN_IF" -d "$SCOPE_IP" -p tcp -j $CHAIN_IN
	else
		ipt -A POSTROUTING -o "$WAN_IF" -p tcp -j $CHAIN_OUT
		ipt -A INPUT -i "$WAN_IF" -p tcp -j $CHAIN_IN
		ipt -A FORWARD -i "$WAN_IF" -p tcp -j $CHAIN_IN
	fi
}

is_running()
{
	[ -f "$PIDFILE" ] && kill -0 "$(cat "$PIDFILE")" 2>/dev/null
}

daemon_start()
{
	is_running && return 0
	rm -f "$PIDFILE"
	[ -x "$NFQWS2" ] || { log "nfqws2 not found under $ZAPRET_DIR"; return 1; }
	local excl=
	[ -s "$HOSTLIST_EXCLUDE" ] && excl="--hostlist-exclude=$HOSTLIST_EXCLUDE"
	# NFQWS2_STRATEGY is intentionally word-split (globbing off so * ? [ stay literal)
	set -f
	# shellcheck disable=SC2086
	"$NFQWS2" --daemon --pidfile="$PIDFILE" --uid=1:1 --chdir=/tmp \
		--qnum="$QNUM" --fwmark="$DESYNC_MARK" \
		--lua-init=@"$ZAPRET_DIR/lua/zapret-lib.lua" \
		--lua-init=@"$ZAPRET_DIR/lua/zapret-antidpi.lua" \
		$excl $NFQWS2_STRATEGY
	local rc=$?
	set +f
	return $rc
}

daemon_stop()
{
	if is_running; then
		kill "$(cat "$PIDFILE")" 2>/dev/null
	fi
	rm -f "$PIDFILE"
}

DISABLED="$ADDON_DIR/disabled"

init_chains() { CHAIN_OUT=${CHAIN}_OUT; CHAIN_IN=${CHAIN}_IN; }

do_start()
{
	load_config; init_chains
	daemon_start && fw_add && log "started (wan=$WAN_IF queue=$QNUM)"
	# optional site-failure scanner schedule (see ipfix-scan.sh on|off)
	[ -f "$ADDON_DIR/ipfix.enabled" ] && [ -x "$ADDON_DIR/ipfix-scan.sh" ] && "$ADDON_DIR/ipfix-scan.sh" cron-on >/dev/null 2>&1
}

case "$1" in
	start)
		# explicit start: clears the 'disabled' flag
		rm -f "$DISABLED"
		do_start
		;;
	boot)
		# for boot / firewall-start hooks: start unless the user stopped it on purpose
		[ -f "$DISABLED" ] && exit 0
		do_start
		;;
	fwrules)
		# re-add firewall rules only if the daemon is running
		load_config; init_chains
		is_running && fw_add
		;;
	stop)
		# explicit stop: stays stopped across boots and firewall restarts until 'start'
		# 'stop temp' does not set the flag (used by maintenance scripts)
		load_config; init_chains
		fw_remove
		daemon_stop
		[ "$2" = temp ] || { mkdir -p "$ADDON_DIR"; touch "$DISABLED"; }
		log "stopped"
		;;
	restart)
		"$0" stop temp
		"$0" start
		;;
	status)
		load_config; init_chains
		if is_running; then echo "nfqws2: running (pid $(cat "$PIDFILE"))"; else echo "nfqws2: stopped"; fi
		[ -f "$DISABLED" ] && echo "autostart: DISABLED (run '$0 start' to re-enable)" || echo "autostart: enabled"
		echo "firewall rules: $({ ipt -S $CHAIN_OUT; ipt -S $CHAIN_IN; } 2>/dev/null | grep -c NFQUEUE) queue rule(s), queue $QNUM, wan $WAN_IF"
		echo "strategy: $NFQWS2_STRATEGY"
		cru l 2>/dev/null | grep -q ipfix && echo "site scanner: scheduled" || echo "site scanner: off (ipfix-scan.sh check <domain> to test a site)"
		;;
	*)
		echo "Usage: $0 {start|stop|restart|status|boot|fwrules}"
		exit 1
		;;
esac
