#!/bin/sh
# ipfix-scan.sh - REPORT ONLY.
# Finds domains whose TCP connections are silently dropped (IP-level blocking), as opposed
# to DPI blocking (which Zapret-Reloaded fixes). Changes nothing.
#
# 1. conntrack: flows stuck in SYN_SENT [UNREPLIED] to :80/:443 for >= MIN_AGE seconds
# 2. map the stuck IP to domain(s) via the AdGuard Home query log of the client that connected
# 3. test every IP of those domains with a TCP connect and give a verdict
#
# Usage: ipfix-scan.sh            scan once
#        ipfix-scan.sh domain.com check a single domain (skip steps 1-2)
#
# Runs on busybox ash. Needs curl, nslookup, awk.

MIN_AGE=${MIN_AGE:-8}          # seconds a SYN must be unanswered
MIN_FLOWS=${MIN_FLOWS:-2}      # unanswered flows to the same IP before we care
QLOG=${QLOG:-/opt/etc/AdGuardHome/data/querylog.json}
QLOG_LINES=${QLOG_LINES:-6000}
MAX_CANDIDATES=${MAX_CANDIDATES:-400}
CONNECT_TIMEOUT=${CONNECT_TIMEOUT:-4}
LOGFILE=${LOGFILE:-/tmp/zapret-reloaded-ipfix.log}
# one IP (or prefix ending in a dot, e.g. 47.236.) per line; '#' comments allowed
IGNORE=${IGNORE:-/jffs/addons/zapret-reloaded/ipfix-ignore.txt}
CONTROL_IP=${CONTROL_IP:-1.1.1.1}
TMP=/tmp/ipfix.$$
mkdir -p $TMP
trap 'rm -rf $TMP' EXIT

SYN_TIMEOUT=$(cat /proc/sys/net/netfilter/nf_conntrack_tcp_timeout_syn_sent 2>/dev/null || echo 120)

report()
{
	echo "$*"
	# keep the log small: drop to the last 1500 lines once it passes ~300 KB
	[ -f "$LOGFILE" ] && [ "$(wc -c < "$LOGFILE")" -gt 300000 ] && tail -n 1500 "$LOGFILE" > "$LOGFILE.tmp" && mv "$LOGFILE.tmp" "$LOGFILE"
	echo "$(date '+%F %T') $*" >> "$LOGFILE" 2>/dev/null
}

# --- helpers ---------------------------------------------------------------

# true if TCP connect to ip:443 works within CONNECT_TIMEOUT
tcp_ok()
{
	local t
	t=$(curl -sk -o /dev/null --connect-timeout "$CONNECT_TIMEOUT" -m $((CONNECT_TIMEOUT+2)) \
		-w '%{time_connect}' "https://$1:443/" 2>/dev/null)
	# curl prints 0.000000 when the TCP connection was never established
	[ -n "$t" ] && [ "$t" != "0.000000" ] && [ "$t" != "0" ]
}

# resolve name -> IPv4 addresses (one per line); $2 = optional DNS server (default: local resolver)
resolve4()
{
	nslookup "$1" $2 2>/dev/null | awk '/^Name:/{f=1} f && /^Address/{for(i=1;i<=NF;i++) if($i ~ /^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$/) print $i}'
}

# prints "yes" if the IPv4 is in a published Cloudflare range
is_cloudflare()
{
	echo "$1" | awk '
	function n(ip,  a){ split(ip,a,"."); return ((a[1]*256+a[2])*256+a[3])*256+a[4] }
	BEGIN{
		split("173.245.48.0/20 103.21.244.0/22 103.22.200.0/22 103.31.4.0/22 141.101.64.0/18 108.162.192.0/18 190.93.240.0/20 188.114.96.0/20 197.234.240.0/22 198.41.128.0/17 162.158.0.0/15 104.16.0.0/13 104.24.0.0/14 172.64.0.0/13 131.0.72.0/22", R, " ")
	}
	{
		x=n($1); r="no"
		for(i in R){ split(R[i],c,"/"); sz=2^(32-c[2]); b=n(c[1]); if(x>=b && x<b+sz){ r="yes"; break } }
		print r
	}'
}

# verdict for one domain: prints per-IP results and a verdict
check_domain()
{
	local dom="$1" ips ip ok=0 bad=0 cf= line=
	ips=$(resolve4 "$dom")
	if [ -z "$ips" ]; then report "  $dom: no IPv4 answer (DNS)"; return; fi
	for ip in $ips; do
		[ "$(is_cloudflare "$ip")" = yes ] && cf=" [cloudflare]"
		if tcp_ok "$ip"; then ok=$((ok+1)); line="$line $ip=ok"; else bad=$((bad+1)); line="$line $ip=DROP"; fi
	done
	if [ $bad -gt 0 ] && [ $ok -eq 0 ]; then v="IP-BLOCKED (all addresses unreachable)"
	elif [ $bad -gt 0 ]; then v="PARTIAL (some addresses unreachable)"
	else v="reachable now (transient or recovered)"; fi
	report "  $dom$cf:$line -> $v"
}

control_ok() { tcp_ok "$CONTROL_IP"; }

# Build "client name ip" map from the A records AdGuard actually returned (decoded from the
# base64 DNS wire-format answers in the query log). Pure awk: no per-line subprocesses.
build_map()
{
	# $1 - extended regex of client IPs to decode (default: all)
	tail -n "$QLOG_LINES" "$QLOG" | grep -F '"QT":"A"' | grep -E "\"IP\":\"(${1:-[0-9.]+})\"" | nice -n 10 awk '
	BEGIN { A="ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/" }
	function field(l, key,   i, r) {
		i = index(l, "\"" key "\":\"")
		if (!i) return ""
		r = substr(l, i + length(key) + 4)
		return substr(r, 1, index(r, "\"") - 1)
	}
	{
		qh = field($0, "QH"); ans = field($0, "Answer"); cl = field($0, "IP")
		if (qh == "" || ans == "" || cl == "") next
		n = 0; acc = 0; bits = 0
		for (i = 1; i <= length(ans); i++) {
			c = substr(ans, i, 1)
			if (c == "=") break
			v = index(A, c) - 1
			if (v < 0) continue
			acc = acc * 64 + v; bits += 6
			if (bits >= 8) { bits -= 8; b = int(acc / (2 ^ bits)); acc -= b * (2 ^ bits); B[++n] = b }
		}
		# A record: type 0001 class 0001 ttl(4) rdlength 0004 ip(4)
		for (p = 1; p + 13 <= n; p++)
			if (B[p] == 0 && B[p+1] == 1 && B[p+2] == 0 && B[p+3] == 1 && B[p+8] == 0 && B[p+9] == 4)
				print cl, qh, B[p+10] "." B[p+11] "." B[p+12] "." B[p+13]
	}' | sort -u
}


# --- explicit site checker -------------------------------------------------------
# Diagnoses why one site does not open: DNS, IP block (Cloudflare or not), TLS/DPI, or site-side.
# Note: the router's own test traffic goes through the active Zapret-Reloaded rules, so "works" here
# means "works with the bypass on".
CF_CANDIDATES="104.18.2.1 104.21.0.1 172.67.70.1 104.17.2.1 104.19.2.1 104.20.2.1 104.22.2.1 104.23.2.1 104.26.2.1 172.64.2.1 172.65.2.1 172.66.2.1 172.67.2.1 188.114.96.1 188.114.97.1 162.159.140.1"

# fetch https://$1/ via IP $2; prints: rc code time_connect time_appconnect size server cfchallenge
fetch_via()
{
	local out rc
	out=$(curl -sk -o $TMP/body -D $TMP/hdr -m 10 --connect-timeout 5 --resolve "$1:443:$2" \
		-A "Mozilla/5.0" -w '%{http_code} %{time_connect} %{time_appconnect} %{size_download}' "https://$1/" 2>/dev/null)
	rc=$?
	srv=$(grep -i '^server:' $TMP/hdr 2>/dev/null | head -1 | cut -d: -f2 | tr -d ' \r')
	[ -n "$srv" ] || srv=-
	chal=no
	# real challenge pages only: the cf-mitigated header or the 'Just a moment' interstitial
	{ grep -qi '^cf-mitigated:' $TMP/hdr 2>/dev/null || grep -qi '<title>just a moment' $TMP/body 2>/dev/null; } && chal=yes
	echo "$rc $out $srv $chal"
}

page_title() { grep -io '<title>[^<]*' "$TMP/body" 2>/dev/null | head -1 | cut -c8-70; }

check_site()
{
	local dom="$1" lips cips gips ips ip cf=no ok_ips= dead_ips= r rc code tc ta sz srv chal state
	echo "=== $dom ==="
	echo "Zapret-Reloaded: $(/jffs/addons/zapret-reloaded/zapret-reloaded.sh status 2>/dev/null | head -1)"

	# 1. DNS
	lips=$(resolve4 "$dom" | sort -u | tr '\n' ' ')
	cips=$(resolve4 "$dom" 1.1.1.1 | sort -u | tr '\n' ' ')
	gips=$(resolve4 "$dom" 8.8.8.8 | sort -u | tr '\n' ' ')
	echo "DNS local   : ${lips:-(no answer)}"
	echo "DNS 1.1.1.1 : ${cips:-(no answer)}"
	echo "DNS 8.8.8.8 : ${gips:-(no answer)}"
	if [ -z "$lips" ] && [ -n "$cips$gips" ]; then
		echo "-> DNS: local resolver returned nothing but public ones did. Check AdGuard filtering/rewrites for $dom."
	elif [ -z "$lips$cips$gips" ]; then
		echo "-> DNS: nobody resolves $dom. The name may not exist or all resolvers are blocked."
		return 0
	fi
	if [ -n "$lips" ] && [ -n "$cips" ]; then
		same=no; for ip in $lips; do case " $cips " in *" $ip "*) same=yes ;; esac; done
		[ "$same" = no ] && echo "note: local DNS answer differs from public resolvers (AdGuard rewrite/filter, or CDN geo-routing)."
	fi
	ips=${IPS:-$lips}
	[ -n "$ips" ] || ips="$cips $gips"
	[ -n "$IPS" ] && echo "(testing forced IPs: $IPS)"

	# 2. TCP per IP
	for ip in $ips; do
		[ "$(is_cloudflare "$ip")" = yes ] && cf=yes
		if tcp_ok "$ip"; then ok_ips="$ok_ips $ip"; echo "TCP $ip:443  : connects"; else dead_ips="$dead_ips $ip"; echo "TCP $ip:443  : NO ANSWER (SYN dropped)"; fi
	done
	[ "$cf" = yes ] && echo "Cloudflare-hosted: yes"

	# 3. HTTPS through the first reachable IP
	if [ -n "$ok_ips" ]; then
		ip=$(echo $ok_ips | cut -d' ' -f1)
		r=$(fetch_via "$dom" "$ip"); set -- $r
		rc=$1; code=$2; tc=$3; ta=$4; sz=$5; srv=$6; chal=$7
		echo "HTTPS via $ip : curl rc=$rc http=$code connect=${tc}s tls=${ta}s bytes=$sz server=${srv:-?} cf-challenge=$chal"
		case "$rc:$code" in
			0:2*|0:3*) echo "-> WORKS. Site opens from the router. title: $(page_title)"
				echo "   If it fails on a device: browser/app issue, TLS1.2-only client, a stale DNS cache, or another domain the page needs (CDN/video)." ;;
			0:403|0:429|0:503)
				if [ "$chal" = yes ]; then echo "-> Reachable, but Cloudflare is showing a challenge/block page (site-side bot protection, not your ISP)."
				else echo "-> Reachable, but the site answered $code (site-side block, rate limit or geo-restriction), not a network block."; fi ;;
			35:*|56:*) echo "-> TCP connects but the TLS handshake is reset: DPI/SNI blocking. This is what Zapret-Reloaded targets; the current strategy is not getting through for this site." ;;
			28:*) if [ "$ta" = "0.000000" ]; then echo "-> TCP connects but the TLS handshake stalls: DPI dropping the ClientHello (Zapret-Reloaded territory)."
				else echo "-> Connects and handshakes but the response stalls/times out: server slow, or throttling after the handshake."; fi ;;
			*) echo "-> Unclear: rc=$rc http=$code. Re-run, or check with 'curl -v' manually." ;;
		esac
	fi

	# 4. nothing reachable -> IP-level block, try alternate Cloudflare IPs
	if [ -z "$ok_ips" ]; then
		echo "-> IP-BLOCK: no address of $dom accepts TCP connections. Zapret-Reloaded cannot fix this (it only changes packets after a connection opens)."
		if [ "$cf" = yes ]; then
			echo "   $dom is on Cloudflare, which serves any site from any of its IPs. Looking for unblocked ones (this takes up to a minute)..."
			good=; n=0
			: > $TMP/titles
			for ip in $CF_CANDIDATES; do
				case " $ips " in *" $ip "*) continue ;; esac
				r=$(fetch_via "$dom" "$ip"); set -- $r
				rc=$1; code=$2; sz=$5; chal=$7
				case "$rc:$code" in
					0:200|0:301|0:302|0:307|0:308)
						[ "$chal" = yes ] && continue
						t=$(page_title)
						echo "   $ip -> http=$code bytes=$sz title='$t'"
						good="$good $ip"; n=$((n+1)); echo "$t" >> $TMP/titles
						[ $n -ge 3 ] && break ;;
				esac
			done
			if [ -n "$good" ]; then
				echo "-> FIX CANDIDATES (serve the real site; verify the title matches what you expect):$good"
				echo "   Add an AdGuard Home DNS rewrite: $dom -> $(echo $good | cut -d' ' -f1)  (Filters > DNS rewrites)."
				echo "   Not automatic: Cloudflare may stop serving it this way; re-run this check if it breaks."
			else
				echo "-> No working alternate Cloudflare IP found. The block may cover more than those IPs, or the site restricts access."
			fi
		else
			echo "   $dom does not look like Cloudflare, so alternate-IP rewriting won't work. Options: a VPN/proxy route for this domain, or check if it is simply down."
		fi
	fi
}

# --- subcommands ------------------------------------------------------------------
case "$1" in
	on)       touch /jffs/addons/zapret-reloaded/ipfix.enabled; cru a ipfix "*/10 * * * * $0" 2>/dev/null; echo "background scan ON (every 10 min, log: $LOGFILE)"; exit 0 ;;
	off)      rm -f /jffs/addons/zapret-reloaded/ipfix.enabled; cru d ipfix 2>/dev/null; echo "background scan OFF"; exit 0 ;;
	status)   if cru l 2>/dev/null | grep -q ipfix; then echo "background scan: ON"; else echo "background scan: OFF"; fi
	          [ -f "$LOGFILE" ] && echo "log: $LOGFILE ($(wc -l < "$LOGFILE") lines)"; exit 0 ;;
	cron-on)  cru a ipfix "*/10 * * * * $0" 2>/dev/null; exit 0 ;;
	cron-off) cru d ipfix 2>/dev/null; exit 0 ;;
	dump-map) build_map; exit 0 ;;
	check)    [ -n "$2" ] || { echo "usage: $0 check <domain>"; exit 1; }
	          control_ok || { echo "control $CONTROL_IP unreachable - internet down, aborting"; exit 1; }
	          check_site "$2"; exit 0 ;;
	scan|"")  ;;
	-h|--help|help) cat <<'USAGE'
ipfix-scan.sh check <domain>   diagnose one site: DNS, IP block, Cloudflare, TLS/DPI, site-side
ipfix-scan.sh on | off         enable/disable the background scan (every 10 min, report only)
ipfix-scan.sh status           show whether the background scan is on
ipfix-scan.sh scan             run the scan once now (default with no argument)
USAGE
	          exit 0 ;;
	*)        # bare domain = check
	          control_ok || { echo "control $CONTROL_IP unreachable - internet down, aborting"; exit 1; }
	          check_site "$1"; exit 0 ;;
esac

# --- scan ----------------------------------------------------------------------
control_ok || { echo "control $CONTROL_IP unreachable - internet down, aborting"; exit 1; }

awk -v T="$SYN_TIMEOUT" -v A="$MIN_AGE" '
	$3=="tcp" && $6=="SYN_SENT" && /\[UNREPLIED\]/ {
		src=""; dst=""; dp=""
		for(i=7;i<=NF;i++){
			split($i,kv,"=")
			if(kv[1]=="src" && src=="") src=kv[2]
			else if(kv[1]=="dst" && dst=="") dst=kv[2]
			else if(kv[1]=="dport" && dp=="") dp=kv[2]
		}
		age=T-$5
		if((dp==443 || dp==80) && age>=A) print dst, src, dp, age
	}' /proc/net/nf_conntrack \
| grep -vE '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.|127\.|169\.254\.|224\.|255\.)' > $TMP/stuck0

if [ -s "$IGNORE" ]; then
	# exact IPs and dotted prefixes from the ignore file
	awk 'NR==FNR { sub(/#.*/, ""); gsub(/[ \t\r]/, ""); if ($0 != "") ign[++n] = $0; next }
		{ for (i = 1; i <= n; i++) { l = length(ign[i]); if (substr(ign[i], l) == "." ? substr($1, 1, l) == ign[i] : $1 == ign[i]) next } print }' \
		"$IGNORE" $TMP/stuck0 > $TMP/stuck
else
	cp $TMP/stuck0 $TMP/stuck
fi

if [ ! -s $TMP/stuck ]; then
	[ -n "$VERBOSE" ] && echo "scan: no stuck TCP connections (SYN unanswered >= ${MIN_AGE}s)"
	exit 0
fi

# aggregate per destination IP: count, first client
awk '{c[$1]++; if(!($1 in s)) s[$1]=$2; p[$1]=$3} END{for(i in c) print c[i], i, s[i], p[i]}' $TMP/stuck | sort -rn > $TMP/agg
report "scan: $(wc -l < $TMP/agg) destination IP(s) with unanswered SYNs"

[ -r "$QLOG" ] || report "note: cannot read AdGuard query log $QLOG - will list IPs only"

if [ -r "$QLOG" ]; then
	CLIENTS=$(awk '{print $3}' $TMP/agg | sort -u | tr '\n' '|' | sed 's/|$//; s/\./\\./g')
	build_map "$CLIENTS" > $TMP/map
	report "note: query-log map has $(wc -l < $TMP/map) client/name/ip entries (last $QLOG_LINES log lines)"
fi

while read cnt dst client port; do
	if [ "$cnt" -lt "$MIN_FLOWS" ]; then
		report "- $dst:$port from $client: $cnt stuck flow (below MIN_FLOWS=$MIN_FLOWS, ignored for now)"
		continue
	fi
	report "- $dst:$port from $client: $cnt stuck flows [cloudflare: $(is_cloudflare "$dst")]"
	[ -s "$TMP/map" ] || continue
	awk -v c="$client" -v d="$dst" '$1==c && $3==d {print $2}' $TMP/map | sort -u > $TMP/hits
	if [ ! -s $TMP/hits ]; then
		report "  no DNS answer given to $client contained $dst (hardcoded IP, DoH/DoT, or older than the log window)"
		continue
	fi
	while read name; do check_domain "$name"; done < $TMP/hits
done < $TMP/agg
