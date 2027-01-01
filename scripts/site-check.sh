#!/bin/sh
# site-check.sh - diagnose why a single domain does not open:
# DNS, IP block (Cloudflare or not), TLS/DPI, or site-side issue. Changes nothing.
#
# Usage: site-check.sh <domain>
#        site-check.sh check <domain>
#
# Runs on busybox ash. Needs curl, nslookup, awk.

CONNECT_TIMEOUT=${CONNECT_TIMEOUT:-4}
CONTROL_IP=${CONTROL_IP:-1.1.1.1}
TMP=/tmp/site-check.$$
mkdir -p $TMP
trap 'rm -rf $TMP' EXIT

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

control_ok() { tcp_ok "$CONTROL_IP"; }

# --- site checker ----------------------------------------------------------
# Note: the router's own test traffic goes through the active Zapret-Reloaded rules, so "works" here
# means "works with the bypass on".
CF_CANDIDATES="104.18.2.1 104.21.0.1 172.67.70.1 104.17.2.1 104.19.2.1 104.20.2.1 104.22.2.1 104.23.2.1 104.26.2.1 172.64.2.1 172.65.2.1 172.66.2.1 172.67.2.1 188.114.96.1 188.114.97.1 162.159.140.1"

# fetch https://$1/ via IP $2; prints: rc code time_connect time_appconnect size server cfchallenge
fetch_via()
{
	local out rc
	out=$(curl -sk -L --max-redirs 6 -o $TMP/body -D $TMP/hdr -m 10 --connect-timeout 5 --resolve "$1:443:$2" \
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
	local dom="$1" lips cips gips ips ip cf=no ok_ips= dead_ips= r rc code tc ta sz srv chal same state
	echo "=== $dom ==="
	state=$(/jffs/addons/zapret-reloaded/zapret-reloaded.sh status 2>/dev/null | head -1)
	echo "${state:-Zapret-Reloaded: unknown}"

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

# --- arguments -------------------------------------------------------------
case "$1" in
	check)
		[ -n "$2" ] || { echo "usage: $0 <domain>"; exit 1; }
		control_ok || { echo "control $CONTROL_IP unreachable - internet down, aborting"; exit 1; }
		check_site "$2"
		;;
	""|-h|--help|help)
		echo "Usage: $0 <domain>"
		echo "Diagnose one site: DNS, IP block, Cloudflare, TLS/DPI, or site-side issue."
		[ -n "$1" ] && exit 0 || exit 1
		;;
	*)
		control_ok || { echo "control $CONTROL_IP unreachable - internet down, aborting"; exit 1; }
		check_site "$1"
		;;
esac
