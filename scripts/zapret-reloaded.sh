#!/bin/sh
# Zapret-Reloaded - control script
#
# Usage: zapret-reloaded.sh {start|stop|restart|status|boot|fwrules}
#
# - idempotent: safe to run repeatedly (firewall-start hook calls "fwrules")
# - uses its own iptables chain, queue number and fwmark
# - config: /jffs/addons/zapret-reloaded/config (created with defaults on first run)

ADDON_DIR=/jffs/addons/zapret-reloaded
BIN_DIR=$(cat "$ADDON_DIR/bin_dir" 2>/dev/null)
[ -n "$BIN_DIR" ] || BIN_DIR="$ADDON_DIR"
WEB="$BIN_DIR/zapret-reloaded-web"
# env overrides allow a second, isolated instance (used for strategy testing)
CONFIG="${ZR_CONFIG:-$ADDON_DIR/config}"
PIDFILE="${ZR_PID:-/tmp/zapret-reloaded.pid}"
LOGFILE="${ZR_LOG:-/tmp/zapret-reloaded.log}"
CHAIN="${ZR_CHAIN:-ZAPRET_RELOADED}"

write_default_config()
{
	mkdir -p "$ADDON_DIR"
	{
		printf '# Zapret-Reloaded settings\n'
		printf 'ZAPRET_DIR=%s/engine\n' "$BIN_DIR"
		cat <<'EOF'
QNUM=300
DESYNC_MARK=0x60000000
# empty = autodetect from nvram (ppp0 for PPPoE, else wan0 ifname)
WAN_IF=
PORTS_TCP=80,443
# block outbound QUIC (UDP 443) so browsers fall back to TCP 443 (1=on, 0=off)
BLOCK_QUIC=0
# number of initial packets per connection to queue
PKT_OUT=8
PKT_IN=8
# hostnames that must never be touched (one per line), optional
HOSTLIST_EXCLUDE="$ADDON_DIR/hosts-exclude.txt"
# autohostlist mode: 0 = bypass all traffic (fastest, recommended), 1 = learn blocked sites automatically
AUTO_HOSTLIST=0
HOSTLIST_AUTO="$ADDON_DIR/hosts-auto.txt"
# stubborn sites (one hostname per line) handled by a heavier profile so normal browsing stays fast
HOSTLIST_STUBBORN="$ADDON_DIR/hosts-stubborn.txt"
STUBBORN_STRATEGY='--lua-desync=wssize_fixer:wsize=1:scale=6:cutoff=d2 --payload=tls_client_hello --lua-desync=multidisorder:pos=sniext+4:seqovl=sniext+3'
# test mode: set to an IP (router WAN IP for router-local traffic, or a LAN client IP) to desync ONLY traffic from/to it.
# rules are then inserted BEFORE other bypass rules so they take effect.
# empty = whole network, rules appended
SCOPE_IP=
# DPI desync options. default = fake packets with TTL 5 for TLS and HTTP.
# Use the installer menu > 'Find best strategy' or the web dashboard to scan for your connection.
STRATEGY='--payload=tls_client_hello --lua-desync=fake:blob=fake_default_tls:ip_ttl=5 --payload=http_req --lua-desync=fake:blob=fake_default_http:ip_ttl=5'
EOF
	} >"$CONFIG"
}

load_config()
{
	[ -f "$CONFIG" ] || write_default_config
	. "$CONFIG"
	[ -z "$STRATEGY" ] && [ -n "$NFQWS2_STRATEGY" ] && STRATEGY="$NFQWS2_STRATEGY"
	[ -n "$HOSTLIST_STUBBORN" ] || HOSTLIST_STUBBORN="$ADDON_DIR/hosts-stubborn.txt"
	[ -n "$HOSTLIST_AUTO" ] || HOSTLIST_AUTO="$ADDON_DIR/hosts-auto.txt"
	[ -n "$STUBBORN_STRATEGY" ] || STUBBORN_STRATEGY="--lua-desync=wssize_fixer:wsize=1:scale=6:cutoff=d2 --payload=tls_client_hello --lua-desync=multidisorder:pos=sniext+4:seqovl=sniext+3"
	ENGINE="$ZAPRET_DIR/zapret-reloaded"
	[ -x "$ENGINE" ] || ENGINE="$ZAPRET_DIR/nfq2/nfqws2"
	if [ -z "$WAN_IF" ]; then
		WAN_IF=$(nvram get wan0_pppoe_ifname 2>/dev/null)
		[ -n "$WAN_IF" ] || WAN_IF=$(nvram get wan0_ifname 2>/dev/null)
	fi
}

log()
{
	logger -t zapret-reloaded "$*"
	echo "$*"
	printf '%s [service] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$*" >>"$LOGFILE" 2>/dev/null
	if [ "$(wc -c <"$LOGFILE" 2>/dev/null || echo 0)" -gt 65536 ]; then
		tail -n 300 "$LOGFILE" >"$LOGFILE.tmp" 2>/dev/null && mv "$LOGFILE.tmp" "$LOGFILE" 2>/dev/null
	fi
}

ipt() { iptables -t mangle "$@"; }
iptf() { iptables -t filter "$@"; }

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
	for t in FORWARD OUTPUT; do
		while n=$(iptf -L $t --line-numbers -n 2>/dev/null | awk -v c="$CHAIN_QUIC" '$2 == c {print $1; exit}'); [ -n "$n" ]; do
			iptf -D $t "$n" || break
		done
	done
	iptf -F $CHAIN_QUIC 2>/dev/null
	iptf -X $CHAIN_QUIC 2>/dev/null
}

fw_add()
{
	[ -n "$WAN_IF" ] || { log "cannot determine WAN interface"; return 1; }
	fw_remove
	local pkt_out="${PKT_OUT:-8}" pkt_in="${PKT_IN:-8}"
	if [ "$AUTO_HOSTLIST" = 1 ]; then
		[ "$pkt_out" -lt 16 ] && pkt_out=16
		[ "$pkt_in" -lt 16 ] && pkt_in=16
	fi
	ipt -N $CHAIN_OUT && ipt -N $CHAIN_IN || return 1
	ipt -A $CHAIN_OUT -p tcp -m multiport --dports "$PORTS_TCP" \
		-m connbytes --connbytes 1:"$pkt_out" --connbytes-mode packets --connbytes-dir original \
		-m mark ! --mark "$DESYNC_MARK"/"$DESYNC_MARK" \
		-j NFQUEUE --queue-num "$QNUM" --queue-bypass
	ipt -A $CHAIN_IN -p tcp -m multiport --sports "$PORTS_TCP" \
		-m connbytes --connbytes 1:"$pkt_in" --connbytes-mode packets --connbytes-dir reply \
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
	if [ "$BLOCK_QUIC" = 1 ]; then
		iptf -N $CHAIN_QUIC || return 1
		iptf -A $CHAIN_QUIC -p udp --dport 443 -j REJECT --reject-with icmp-port-unreachable 2>/dev/null || \
			iptf -A $CHAIN_QUIC -p udp --dport 443 -j DROP
		if [ -n "$SCOPE_IP" ]; then
			iptf -I FORWARD 1 -i br+ -o "$WAN_IF" -s "$SCOPE_IP" -p udp --dport 443 -j $CHAIN_QUIC
		else
			iptf -I FORWARD 1 -i br+ -o "$WAN_IF" -p udp --dport 443 -j $CHAIN_QUIC
		fi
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
	[ -x "$ENGINE" ] || { log "engine binary not found under $ZAPRET_DIR"; return 1; }
	local excl=
	[ -s "$HOSTLIST_EXCLUDE" ] && excl="--hostlist-exclude=$HOSTLIST_EXCLUDE"
	local auto_args=
	if [ "$AUTO_HOSTLIST" = 1 ]; then
		touch "$HOSTLIST_AUTO" 2>/dev/null
		chmod 0666 "$HOSTLIST_AUTO" 2>/dev/null
		auto_args="--hostlist-auto=$HOSTLIST_AUTO --hostlist-auto-fail-threshold=2 --hostlist-auto-fail-time=60 --hostlist-auto-retrans-threshold=2 --hostlist-auto-retrans-reset=1 --hostlist-auto-incoming-maxseq=1500"
	fi
	local has_stubborn=0
	if [ -s "$HOSTLIST_STUBBORN" ] && awk '!/^[[:space:]]*(#|$)/ { f=1; exit } END { exit !f }' "$HOSTLIST_STUBBORN" 2>/dev/null; then
		has_stubborn=1
	fi
	local sni_init= sni_hook=
	if [ -f "$ADDON_DIR/zr-sni.lua" ]; then
		touch /tmp/zapret-reloaded-sni.map 2>/dev/null
		chmod 0666 /tmp/zapret-reloaded-sni.map 2>/dev/null
		sni_init="--lua-init=@$ADDON_DIR/zr-sni.lua"
		sni_hook="--payload=tls_client_hello,http_req --lua-desync=zr_sni_log --payload=all"
	fi
	# STRATEGY is intentionally word-split (globbing off so * ? [ stay literal)
	set -f
	if [ "$has_stubborn" = 1 ]; then
		# shellcheck disable=SC2086
		"$ENGINE" --daemon --pidfile="$PIDFILE" --uid=1:1 --chdir=/tmp \
			--qnum="$QNUM" --fwmark="$DESYNC_MARK" \
			--lua-init=@"$ZAPRET_DIR/lua/zapret-lib.lua" \
			--lua-init=@"$ZAPRET_DIR/lua/zapret-antidpi.lua" \
			$sni_init \
			--filter-l7=tls --hostlist="$HOSTLIST_STUBBORN" $excl $sni_hook $STUBBORN_STRATEGY \
			--new $excl $auto_args $sni_hook $STRATEGY
	else
		# shellcheck disable=SC2086
		"$ENGINE" --daemon --pidfile="$PIDFILE" --uid=1:1 --chdir=/tmp \
			--qnum="$QNUM" --fwmark="$DESYNC_MARK" \
			--lua-init=@"$ZAPRET_DIR/lua/zapret-lib.lua" \
			--lua-init=@"$ZAPRET_DIR/lua/zapret-antidpi.lua" \
			$sni_init \
			$excl $auto_args $sni_hook $STRATEGY
	fi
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

init_chains() { CHAIN_OUT=${CHAIN}_OUT; CHAIN_IN=${CHAIN}_IN; CHAIN_QUIC=${CHAIN}_QUIC; }

web_start() { [ -x "$WEB" ] && [ -f "$ADDON_DIR/web.json" ] && "$WEB" start >/dev/null 2>&1; }
web_stop()  { [ -x "$WEB" ] && "$WEB" stop >/dev/null 2>&1; }

do_start()
{
	load_config; init_chains
	local mode=all quic=allow extra=
	[ "$AUTO_HOSTLIST" = 1 ] && mode=autohostlist
	[ "$BLOCK_QUIC" = 1 ] && quic=blocked
	if [ -s "$HOSTLIST_STUBBORN" ] && awk '!/^[[:space:]]*(#|$)/ { f=1; exit } END { exit !f }' "$HOSTLIST_STUBBORN" 2>/dev/null; then
		extra=" stubborn=on"
	fi
	daemon_start && fw_add && log "started (wan=$WAN_IF queue=$QNUM mode=$mode quic=$quic$extra)"
}

case "$1" in
	start)
		# explicit start: clears the 'disabled' flag
		rm -f "$DISABLED"
		do_start
		;;
	boot)
		# for boot / post-mount hooks: start dashboard, and start engine unless stopped on purpose
		web_start
		[ -f "$DISABLED" ] && exit 0
		load_config; init_chains
		[ -x "$ENGINE" ] || exit 0
		do_start
		;;
	post-mount)
		# called by /jffs/scripts/post-mount with the mounted path as $2
		real=$(readlink -f "$BIN_DIR" 2>/dev/null)
		if [ -z "$2" ] || [ "$real" = "$2" ] || [ "${real#$2/}" != "$real" ]; then
			"$0" boot
		fi
		;;
	unmount)
		# called by /jffs/scripts/unmount with the path being unmounted as $2
		real=$(readlink -f "$BIN_DIR" 2>/dev/null)
		if [ -n "$2" ] && { [ "$real" = "$2" ] || [ "${real#$2/}" != "$real" ]; }; then
			web_stop
			"$0" stop temp
		fi
		;;
	fwrules)
		# re-add firewall rules only if the daemon is running
		load_config; init_chains
		is_running && fw_add && log "firewall rules reapplied (wan=$WAN_IF)"
		;;
	stop)
		# explicit stop: stays stopped across boots and firewall restarts until 'start'
		# 'stop temp' does not set the flag (used by maintenance scripts)
		load_config; init_chains
		fw_remove
		daemon_stop
		[ "$2" = temp ] || { mkdir -p "$ADDON_DIR"; touch "$DISABLED"; log "stopped"; }
		;;
	restart)
		"$0" stop temp
		"$0" start
		;;
	status)
		load_config; init_chains
		if is_running; then echo "Zapret-Reloaded: running (pid $(cat "$PIDFILE"))"; else echo "Zapret-Reloaded: stopped"; fi
		[ -f "$DISABLED" ] && echo "autostart: DISABLED (run '$0 start' to re-enable)" || echo "autostart: enabled"
		echo "firewall rules: $({ ipt -S $CHAIN_OUT; ipt -S $CHAIN_IN; } 2>/dev/null | grep -c NFQUEUE) queue rule(s), queue $QNUM, wan $WAN_IF"
		echo "strategy: $STRATEGY"
		;;
	*)
		echo "Usage: $0 {start|stop|restart|status|boot|fwrules|post-mount|unmount}"
		exit 1
		;;
esac
