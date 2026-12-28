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
ZAPRET_DIR=/opt/zapret/zapret2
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
# nfqws2 desync options. default mirrors zapret1 (--dpi-desync=fake --dpi-desync-ttl=5): 7/7 in router-local curl test on FlashFiber
NFQWS2_STRATEGY='--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_ttl=5'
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
	# NFQWS2_STRATEGY is intentionally word-split
	# shellcheck disable=SC2086
	"$NFQWS2" --daemon --pidfile="$PIDFILE" --uid=1:1 --chdir=/tmp \
		--qnum="$QNUM" --fwmark="$DESYNC_MARK" \
		--lua-init=@"$ZAPRET_DIR/lua/zapret-lib.lua" \
		--lua-init=@"$ZAPRET_DIR/lua/zapret-antidpi.lua" \
		$excl $NFQWS2_STRATEGY
}

daemon_stop()
{
	if is_running; then
		kill "$(cat "$PIDFILE")" 2>/dev/null
	fi
	rm -f "$PIDFILE"
}

case "$1" in
	start)
		load_config
		CHAIN_OUT=${CHAIN}_OUT; CHAIN_IN=${CHAIN}_IN
		daemon_start && fw_add && log "started (wan=$WAN_IF queue=$QNUM)"
		;;
	fwrules)
		# called from firewall-start: re-add rules only if daemon is running
		load_config
		CHAIN_OUT=${CHAIN}_OUT; CHAIN_IN=${CHAIN}_IN
		is_running && fw_add
		;;
	stop)
		load_config
		CHAIN_OUT=${CHAIN}_OUT; CHAIN_IN=${CHAIN}_IN
		fw_remove
		daemon_stop
		log "stopped"
		;;
	restart)
		"$0" stop
		"$0" start
		;;
	status)
		load_config
		CHAIN_OUT=${CHAIN}_OUT; CHAIN_IN=${CHAIN}_IN
		if is_running; then echo "nfqws2: running (pid $(cat "$PIDFILE"))"; else echo "nfqws2: stopped"; fi
		ipt -S $CHAIN_OUT 2>/dev/null || echo "firewall: no rules"
		;;
	*)
		echo "Usage: $0 {start|stop|restart|status|fwrules}"
		exit 1
		;;
esac
