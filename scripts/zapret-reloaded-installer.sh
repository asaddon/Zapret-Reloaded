#!/bin/sh
# Zapret-Reloaded - installer / manager
#
# Install (run on the router over SSH):
#   mkdir -p /jffs/addons/zapret-reloaded && curl -fsSL \
#     https://raw.githubusercontent.com/asaddon/Zapret-Reloaded/main/scripts/zapret-reloaded-installer.sh \
#     -o /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh && sh /jffs/addons/zapret-reloaded/zapret-reloaded-installer.sh install
#
# Usage: zapret-reloaded-installer.sh {install|update|uninstall|status|strategy {scan|status|pick}|menu}
# After install, run "zapret-reloaded" (symlink in /opt/bin if Entware is present) or this script with no args for the menu.

REPO="asaddon/Zapret-Reloaded"
ADDON_DIR=/jffs/addons/zapret-reloaded
BIN_DIR_FILE=$ADDON_DIR/bin_dir
SELF=$ADDON_DIR/zapret-reloaded-installer.sh
CTL=$ADDON_DIR/zapret-reloaded.sh
VERSION_FILE=$ADDON_DIR/version
TAG="#zapret-reloaded#"
TMP=/tmp/zapret-reloaded-install

load_bin_dir()
{
	BIN_DIR=$(cat "$BIN_DIR_FILE" 2>/dev/null)
	[ -n "$BIN_DIR" ] || BIN_DIR="$ADDON_DIR"
	ENGINE_DIR=$BIN_DIR/engine
	WEB=$BIN_DIR/zapret-reloaded-web
}
load_bin_dir

is_usb_dir() { [ "$1" != "$ADDON_DIR" ]; }
free_kb() { df -k "$1" 2>/dev/null | awk 'END {print $(NF-2)}'; }

detect_bin_dir()
{
	# prefer mounted Entware USB (/opt -> /tmp/mnt/*)
	if [ -d /opt/bin ]; then
		case "$(readlink -f /opt 2>/dev/null)" in
			/tmp/mnt/*)
				mkdir -p /opt/share/zapret-reloaded 2>/dev/null && [ -w /opt/share/zapret-reloaded ] && { echo /opt/share/zapret-reloaded; return; }
				;;
		esac
	fi
	# else any mounted ext2/3/4 USB drive
	local mnt
	mnt=$(awk '$2 ~ /^\/tmp\/mnt\// && $3 ~ /^ext[234]$/ {print $2; exit}' /proc/mounts 2>/dev/null)
	if [ -n "$mnt" ] && [ -w "$mnt" ]; then
		mkdir -p "$mnt/zapret-reloaded" 2>/dev/null && [ -w "$mnt/zapret-reloaded" ] && { echo "$mnt/zapret-reloaded"; return; }
	fi
	# fallback to internal JFFS
	echo "$ADDON_DIR"
}

say()  { echo "$*"; }
die()  { echo "ERROR: $*" >&2; rm -rf "$TMP"; exit 1; }
ask()  { printf '%s [y/N] ' "$1"; read -r a; [ "$a" = y ] || [ "$a" = Y ]; }

check_env()
{
	[ -n "$(nvram get buildno 2>/dev/null)" ] || die "this does not look like a supported router"
	[ "$(nvram get jffs2_scripts)" = 1 ] || die "enable 'Enable JFFS custom scripts and configs' in Administration > System, then reboot and retry"
	[ -d /jffs ] && [ -w /jffs ] || die "/jffs is not writable"
	which curl >/dev/null 2>&1 || die "curl not found"
	which openssl >/dev/null 2>&1 || die "openssl not found (needed for checksum verification)"
}

# arm = 32-bit ARM userland, arm64 = 64-bit ARM userland.
# Many HND models (e.g. RT-AX86U) run an aarch64 kernel with a 32-bit userland, so look at busybox, not uname.
detect_arch()
{
	case "$(uname -m)" in
		aarch64|arm64)
			[ "$(hexdump -n1 -s4 -e '1/1 "%d"' /bin/busybox 2>/dev/null)" = 2 ] && echo arm64 || echo arm ;;
		arm*) echo arm ;;
		*) return 1 ;;
	esac
}

latest_tag()
{
	curl -fsSL --connect-timeout 15 "https://api.github.com/repos/$REPO/releases/latest" 2>/dev/null \
		| grep -E '"tag_name": *"(r[0-9]|reloaded-v)[^"]*"' | head -1 | sed 's/.*"tag_name": *"\([^"]*\)".*/\1/'
}

installed_version() { cat "$VERSION_FILE" 2>/dev/null; }

# Hook handling only ever ADDS one exact line, and on removal deletes only that exact line.
# Every other line of the user's /jffs/scripts files is left byte-for-byte untouched.
hook_add()
{
	# $1 = hook file name, $2 = command
	local f=/jffs/scripts/$1 line="$2 $TAG"
	if [ ! -f "$f" ]; then
		printf '#!/bin/sh\n\n' > "$f"
	elif grep -qxF "$line" "$f"; then
		chmod +x "$f"
		return 0
	else
		# keep a one-time backup of the original
		[ -f "$f.zapret-reloaded.bak" ] || cp -p "$f" "$f.zapret-reloaded.bak"
		# make sure we do not glue our line onto an unterminated last line
		[ -n "$(tail -c1 "$f")" ] && printf '\n' >> "$f"
		grep -q '^[[:space:]]*exit\b' "$f" && say "WARNING: $f contains an 'exit' line; Zapret-Reloaded hook may not run. Move the '$TAG' line above it."
	fi
	chmod +x "$f"
	printf '%s\n' "$line" >> "$f"
}

hook_remove()
{
	# $1 = hook file name, $2 = command; removes only our exact line
	local f=/jffs/scripts/$1 line="$2 $TAG" tmp=/tmp/zapret-reloaded-hook.$$
	[ -f "$f" ] && grep -qxF "$line" "$f" || return 0
	grep -vxF "$line" "$f" > "$tmp"
	cat "$tmp" > "$f"   # rewrite in place, keeps permissions
	rm -f "$tmp"
}

hooks_remove()
{
	hook_remove services-start "$CTL boot"
	hook_remove services-start "$ADDON_DIR/zapret-reloaded-web start"
	hook_remove firewall-start "$CTL fwrules"
	hook_remove post-mount "$CTL post-mount \"\$1\""
	hook_remove unmount "$CTL unmount \"\$1\""
}

fetch_and_install()
{
	local arch tag base pkg sum want got old_bin new_bin avail
	arch=$(detect_arch) || die "unsupported CPU architecture: $(uname -m)"
	tag=${1:-$(latest_tag)}
	[ -n "$tag" ] || die "no release found for $REPO (has an r* tag been published?)"

	old_bin="$BIN_DIR"
	new_bin=$(detect_bin_dir)
	if [ "$new_bin" != "$old_bin" ] || [ ! -d "$new_bin/engine" ]; then
		avail=$(free_kb "$new_bin")
		if [ -n "$avail" ] && [ "$avail" -lt 10240 ]; then
			die "not enough free space on $new_bin (${avail} KB free, need 10240 KB)"
		fi
	fi
	is_usb_dir "$new_bin" && say "storage: $new_bin (USB)" || say "storage: $new_bin (JFFS)"
	say "release $tag, architecture $arch"

	rm -rf "$TMP"; mkdir -p "$TMP" || die "cannot create $TMP"
	base="https://github.com/$REPO/releases/download/$tag"
	pkg="zapret-reloaded-$tag-$arch.tar.gz"
	if ! curl -fsSL --connect-timeout 15 "$base/$pkg" -o "$TMP/$pkg" 2>/dev/null; then
		pkg="zapret-reloaded-$arch.tar.gz"
		curl -fsSL --connect-timeout 15 "$base/$pkg" -o "$TMP/$pkg" || die "download failed: $base/$pkg"
	fi
	curl -fsSL --connect-timeout 15 "$base/$pkg.sha256" -o "$TMP/$pkg.sha256" || die "checksum download failed"
	want=$(awk '{print $1}' "$TMP/$pkg.sha256")
	got=$(openssl dgst -sha256 "$TMP/$pkg" | awk '{print $NF}')
	[ -n "$want" ] && [ "$want" = "$got" ] || die "checksum mismatch, aborting"
	tar -xzf "$TMP/$pkg" -C "$TMP" || die "extract failed"

	local src="$TMP/zapret-reloaded"
	local eng="$src/zapret-reloaded"
	[ -f "$eng" ] || eng="$src/nfq2/nfqws2"
	[ -x "$eng" ] || chmod +x "$eng"
	"$eng" --version >/dev/null 2>&1 || die "downloaded engine binary does not run on this router"

	# stop (without setting the 'disabled' flag), swap engine, restart
	local was_running=0
	[ -x "$CTL" ] && "$CTL" status 2>/dev/null | grep -q 'Zapret-Reloaded: running' && was_running=1
	[ -x "$CTL" ] && "$CTL" stop temp >/dev/null 2>&1
	if [ "$old_bin" != "$new_bin" ] && [ -x "$old_bin/zapret-reloaded-web" ]; then
		"$old_bin/zapret-reloaded-web" stop >/dev/null 2>&1
	fi

	mkdir -p "$ADDON_DIR" "$new_bin"
	rm -rf "$new_bin/engine"; mkdir -p "$new_bin/engine"
	for i in zapret-reloaded zapret-reloaded-mdig lua files blockcheck2.sh blockcheck2.d common config.default LICENSE.txt; do
		[ -e "$src/$i" ] && cp -R "$src/$i" "$new_bin/engine/"
	done
	# scripts live in the addon dir; user data (config, lists) is never overwritten.
	# replace via temp file + mv so running scripts/binaries keep their old inode (no "text file busy",
	# and this installer is not rewritten underneath the shell that is executing it)
	for f in "$src/scripts"/*.sh "$src/scripts"/*.lua; do
		[ -f "$f" ] && install_file "$f" "$ADDON_DIR/$(basename "$f")"
	done
	# remove legacy background site scanner if present
	cru d ipfix 2>/dev/null
	rm -f "$ADDON_DIR/ipfix-scan.sh" "$ADDON_DIR/ipfix.enabled"
	[ -f "$src/zapret-reloaded-web" ] && install_file "$src/zapret-reloaded-web" "$new_bin/zapret-reloaded-web"
	chmod +x "$new_bin/engine/zapret-reloaded"
	[ -f "$new_bin/engine/zapret-reloaded-mdig" ] && chmod +x "$new_bin/engine/zapret-reloaded-mdig"
	echo "$new_bin" > "$BIN_DIR_FILE"
	load_bin_dir
	if [ "$old_bin" != "$new_bin" ]; then
		rm -rf "$old_bin/engine" "$old_bin/zapret-reloaded-web"
		is_usb_dir "$old_bin" && rmdir "$old_bin" 2>/dev/null || true
		if [ -f "$ADDON_DIR/config" ]; then
			local cur_zd
			cur_zd=$(grep '^ZAPRET_DIR=' "$ADDON_DIR/config" | head -1 | cut -d= -f2-)
			case "$cur_zd" in
				"$old_bin/engine"|"\$ADDON_DIR/engine"|'"$ADDON_DIR/engine"'|"'$old_bin'/engine")
					sed -i "s|^ZAPRET_DIR=.*|ZAPRET_DIR=$new_bin/engine|" "$ADDON_DIR/config"
					;;
			esac
		fi
	fi
	echo "$tag" > "$VERSION_FILE"
	rm -rf "$TMP"

	hook_remove services-start "$ADDON_DIR/zapret-reloaded-web start"
	hook_add services-start "$CTL boot"
	hook_add firewall-start "$CTL fwrules"
	if is_usb_dir "$BIN_DIR"; then
		hook_add post-mount "$CTL post-mount \"\$1\""
		hook_add unmount "$CTL unmount \"\$1\""
	else
		hook_remove post-mount "$CTL post-mount \"\$1\""
		hook_remove unmount "$CTL unmount \"\$1\""
	fi
	[ -d /opt/bin ] && ln -sf "$SELF" /opt/bin/zapret-reloaded

	# first run writes the default config
	"$CTL" status >/dev/null 2>&1
	if [ "$was_running" = 1 ] || [ "$2" = start ]; then "$CTL" start; fi
	web_setup
}

install_file()
{
	cp "$1" "$2.new" && chmod +x "$2.new" && mv -f "$2.new" "$2"
}

# dashboard: make sure a login exists, then (re)start it so a new binary is used
web_setup()
{
	[ -x "$WEB" ] || return 0
	if [ ! -f "$ADDON_DIR/web.json" ]; then
		if [ -t 0 ]; then
			say ""
			say "Set a password for the web dashboard (user: admin, at least 6 characters)."
			web_passwd_prompt || "$WEB" passwd --random admin
		else
			"$WEB" passwd --random admin
		fi
	fi
	"$WEB" restart >/dev/null 2>&1
	"$WEB" status
}

web_passwd_prompt()
{
	local a b
	stty -echo 2>/dev/null
	printf 'password: '; read -r a; echo
	printf 'repeat:   '; read -r b; echo
	stty echo 2>/dev/null
	if [ -z "$a" ] || [ "$a" != "$b" ]; then say "passwords do not match or are empty, generating one"; return 1; fi
	printf '%s\n' "$a" | "$WEB" passwd admin >/dev/null || return 1
	say "dashboard password set"
}

do_install()
{
	check_env
	if [ -n "$(installed_version)" ]; then
		say "already installed ($(installed_version)); use 'update' to upgrade"
		return 0
	fi
	local fresh=1
	[ -f "$ADDON_DIR/config" ] && fresh=0
	fetch_and_install "" start
	say "installed $(installed_version) and started. Run 'sh $SELF' for the menu."
	if [ "$fresh" = 1 ]; then
		say ""
		say "Zapret-Reloaded is using a default strategy tuned for one ISP; it may not work on yours."
		if [ -t 0 ] && ask "Scan for the best strategy for your connection now?"; then
			strategy_scan
		else
			say "You can scan any time: menu > Find best strategy"
		fi
	fi
}

do_update()
{
	check_env
	local cur new
	cur=$(installed_version); new=$(latest_tag)
	[ -n "$cur" ] || die "not installed"
	[ -n "$new" ] || die "could not query latest release"
	if [ "$cur" = "$new" ] && [ "$1" != --force ] && [ "$1" != -f ]; then say "already up to date ($cur)"; return 0; fi
	say "updating $cur -> $new"
	fetch_and_install "$new"
	say "updated to $(installed_version)"
}

do_uninstall()
{
	ask "Remove Zapret-Reloaded and its firewall rules?" || return 0
	[ -x "$CTL" ] && "$CTL" stop temp >/dev/null 2>&1
	cru d ipfix 2>/dev/null
	scan_running && kill "$(cat "$BC_PID")" 2>/dev/null
	[ -x "$WEB" ] && "$WEB" stop >/dev/null 2>&1
	hooks_remove
	[ -L /opt/bin/zapret-reloaded ] && rm -f /opt/bin/zapret-reloaded
	if ask "Also delete your config and lists in $ADDON_DIR?"; then
		rm -rf "$ENGINE_DIR" "$WEB" "$ADDON_DIR"
	else
		rm -rf "$ENGINE_DIR" "$WEB" "$BIN_DIR_FILE" "$VERSION_FILE" "$CTL" "$ADDON_DIR/blockcheck-run.sh" "$ADDON_DIR/site-check.sh" "$ADDON_DIR/zr-sni.lua" "$ADDON_DIR/ipfix-scan.sh" "$ADDON_DIR/ipfix.enabled"
	fi
	is_usb_dir "$BIN_DIR" && rmdir "$BIN_DIR" 2>/dev/null || true
	say "Zapret-Reloaded removed"
}

# ---------- strategy finder (wraps blockcheck-run.sh) ----------
BC_PID=/tmp/zapret-reloaded-blockcheck.pid
BC_SUMMARY=$ADDON_DIR/blockcheck-summary.txt
BC_STATUS=$ADDON_DIR/blockcheck-status.txt
SCAN_DOMAINS_FILE=$ADDON_DIR/scan-domains
DEFAULT_DOMAINS="pornhub.com xvideos.com xnxx.com paradisehill.cc"
TAB=$(printf '\t')

scan_running() { [ -f "$BC_PID" ] && kill -0 "$(cat "$BC_PID")" 2>/dev/null; }

scan_domains()
{
	local d
	d=$(cat "$SCAN_DOMAINS_FILE" 2>/dev/null)
	[ -n "$d" ] && echo "$d" || echo "$DEFAULT_DOMAINS"
}

strategy_scan()
{
	if scan_running; then say "a scan is already running"; strategy_status; return 0; fi
	[ -x "$ADDON_DIR/blockcheck-run.sh" ] || die "blockcheck-run.sh missing, reinstall"
	local d last
	last=$(scan_domains)
	if [ -t 0 ]; then
		echo "Sites that are blocked by your ISP, space separated"
		printf '[%s]: ' "$last"; read -r d
	fi
	[ -n "$d" ] || d="$last"
	echo "$d" > "$SCAN_DOMAINS_FILE"
	say "The scan turns the bypass OFF while it runs and takes about 15-20 minutes per site."
	say "It keeps running if you close SSH. Zapret-Reloaded is restored automatically when it ends."
	if [ -t 0 ]; then ask "Start the scan now?" || return 0; fi
	rm -f "$BC_SUMMARY"
	DOMAINS="$d" nohup sh "$ADDON_DIR/blockcheck-run.sh" >/dev/null 2>&1 &
	sleep 2
	say "scan started. Check it later from the menu (Find best strategy) or: sh $SELF strategy status"
}

strategy_status()
{
	if scan_running; then
		say "scan running (pid $(cat "$BC_PID")):"
		tail -n 3 "$BC_STATUS" 2>/dev/null
	elif [ -s "$BC_SUMMARY" ]; then
		say "last scan finished: $(tail -n 1 "$BC_STATUS" 2>/dev/null | cut -c1-19)"
		say "$(strategy_candidates | wc -l) candidate strategies. Pick one with: sh $SELF strategy pick"
	else
		say "no scan results yet"
	fi
}

# prints up to 10 lines: score<TAB>coverage<TAB>strategy, best first.
# Ranks by total successes across tests (tls12/tls13 x sites); ties keep blockcheck's order.
strategy_candidates()
{
	[ -s "$BC_SUMMARY" ] || return 0
	awk '
	function add(s, t, k, n,   i) {
		if (!(s in idx)) { idx[s] = ++N; str[N] = s }
		i = idx[s]; score[i] += k
		desc[i] = desc[i] (desc[i] != "" ? ", " : "") t " " k "/" n
	}
	{ gsub(/\r/, "") }
	/^\* COVERAGE/ { cov = 1; next }
	cov && $0 == "" { cov = 0; next }
	/ : nfqws2 / {
		s = $0; sub(/.* : nfqws2 /, "", s)
		t = ""; if (match($0, /curl_test_[a-z0-9_]+/)) { t = substr($0, RSTART + 10, RLENGTH - 10); sub(/^https_/, "", t) }
		if (cov && match($0, /^[0-9]+\/[0-9]+ /)) {
			split(substr($0, 1, RLENGTH - 1), a, "/"); add(s, t, a[1], a[2]); have = 1
		} else if (!cov && !/^\* /) {
			k = s SUBSEP t; if (!(k in fb)) order[++F] = k; fb[k]++
		}
	}
	END {
		if (!have) for (j = 1; j <= F; j++) { split(order[j], p, SUBSEP); add(p[1], p[2], fb[order[j]], "?") }
		for (i = 1; i <= N; i++) print score[i] "\t" i "\t" desc[i] "\t" str[i]
	}' "$BC_SUMMARY" | sort -t "$TAB" -k1,1nr -k2,2n | head -n 10 | cut -f1,3,4
}

current_strategy() { ( . "$ADDON_DIR/config" 2>/dev/null; echo "${STRATEGY:-$NFQWS2_STRATEGY}" ); }

test_sites()
{
	# prints per-site result, returns 0 if at least one site answered
	local d code ok=1
	for d in $(scan_domains); do
		code=$(curl -s -o /dev/null -m 8 -w '%{http_code}' "https://$d" 2>/dev/null)
		[ -n "$code" ] && [ "$code" != 000 ] && { ok=0; say "  $d: OK ($code)"; } || say "  $d: FAILED"
	done
	return $ok
}

apply_strategy()
{
	local cfg=$ADDON_DIR/config tmp=/tmp/zapret-reloaded-cfg.$$ q
	cp -p "$cfg" "$cfg.prev"
	# single-quote the value so it is stored verbatim (strategies contain quotes, # and <)
	q=$(printf '%s' "$1" | sed "s/'/'\\\\''/g")
	grep -vE '^(STRATEGY|NFQWS2_STRATEGY)=' "$cfg" > "$tmp"
	printf "STRATEGY='%s'\n" "$q" >> "$tmp"
	cat "$tmp" > "$cfg"; rm -f "$tmp"
	[ "$(current_strategy)" = "$1" ] || { cp -p "$cfg.prev" "$cfg"; die "failed to write strategy to config, restored previous config"; }
	"$CTL" restart >/dev/null 2>&1
	sleep 2
	say "testing with the new strategy:"
	if test_sites; then
		say "strategy applied (previous config saved as $cfg.prev)"
	else
		say "no test site worked with this strategy"
		if ask "Restore the previous strategy?"; then
			cp -p "$cfg.prev" "$cfg"; "$CTL" restart >/dev/null 2>&1; say "previous strategy restored"
		fi
	fi
}

strategy_pick()
{
	if scan_running; then strategy_status; return 0; fi
	[ -s "$BC_SUMMARY" ] || { say "no scan results yet, run a scan first"; return 0; }
	local list=/tmp/zapret-reloaded-cand.$$ n=0 c strat score desc
	strategy_candidates > "$list"
	[ -s "$list" ] || { rm -f "$list"; say "the scan found no working strategy for your sites"; return 0; }
	echo "Current strategy:"
	echo "  $(current_strategy)"
	echo "Strategies that worked in the scan (best first):"
	while IFS="$TAB" read -r score desc strat; do
		n=$((n+1)); echo " $n) [$desc]"; echo "    $strat"
	done < "$list"
	printf 'Pick a number (Enter = keep current): '; read -r c
	case "$c" in ''|*[!0-9]*) rm -f "$list"; say "kept current strategy"; return 0 ;; esac
	[ "$c" -ge 1 ] && [ "$c" -le "$n" ] || { rm -f "$list"; say "invalid choice"; return 0; }
	strat=$(sed -n "${c}p" "$list" | cut -f3)
	rm -f "$list"
	apply_strategy "$strat"
}

strategy_menu()
{
	if scan_running; then strategy_status; return 0; fi
	if [ -s "$BC_SUMMARY" ]; then
		echo " 1) Pick a strategy from the last scan"
		echo " 2) Run a new scan"
		printf '> '; read -r c
		case "$c" in 1) strategy_pick ;; 2) strategy_scan ;; esac
	else
		strategy_scan
	fi
}

web_menu()
{
	[ -x "$WEB" ] || { say "dashboard not installed (update to the latest release)"; return 0; }
	"$WEB" status
	echo " 1) Set dashboard password   2) Restart dashboard   3) Stop dashboard"
	printf '> '; read -r c
	case "$c" in
		1) web_passwd_prompt ;;
		2) "$WEB" restart ;;
		3) "$WEB" stop ;;
	esac
}

do_status()
{
	say "version: $(installed_version)"
	say "storage: $BIN_DIR"
	[ -x "$CTL" ] && "$CTL" status
	[ -x "$WEB" ] && "$WEB" status
}

menu()
{
	while :; do
		echo
		echo "Zapret-Reloaded  [$(installed_version)]"
		echo " 1) Status         6) Find best strategy"
		echo " 2) Start          7) Edit config"
		echo " 3) Stop           8) Update"
		echo " 4) Restart        9) Uninstall"
		echo " 5) Check a site"
		echo " w) Web dashboard: password / status"
		echo " e) Exit"
		printf '> '; read -r c
		case "$c" in
			1) do_status ;;
			2) "$CTL" start ;;
			3) "$CTL" stop ;;
			4) "$CTL" restart ;;
			5) printf 'domain: '; read -r d; "$ADDON_DIR/site-check.sh" "$d" ;;
			6) strategy_menu ;;
			7) ${EDITOR:-vi} "$ADDON_DIR/config"; ask "Restart now?" && "$CTL" restart ;;
			8) do_update ;;
			9) do_uninstall; [ -d "$ADDON_DIR" ] || exit 0 ;;
			w|W) web_menu ;;
			e|E|q) exit 0 ;;
		esac
	done
}

case "$1" in
	install)   do_install ;;
	update)    do_update "$2" ;;
	uninstall) do_uninstall ;;
	status)    do_status ;;
	strategy)
		case "$2" in
			scan)   strategy_scan ;;
			status) strategy_status ;;
			pick)   strategy_pick ;;
			*)      echo "Usage: $0 strategy {scan|status|pick}"; exit 1 ;;
		esac ;;
	menu|"")   if [ -n "$(installed_version)" ]; then menu; else do_install; fi ;;
	*)         echo "Usage: $0 {install|update|uninstall|status|strategy|menu}"; exit 1 ;;
esac
