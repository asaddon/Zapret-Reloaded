#!/bin/sh
# zapret2 for Asuswrt-Merlin - installer / manager
#
# Install (run on the router over SSH):
#   mkdir -p /jffs/addons/zapret2 && curl -fsSL \
#     https://raw.githubusercontent.com/asaddon/Zapret-Reloaded/merlin-support/init.d/merlin/zapret2-installer.sh \
#     -o /jffs/addons/zapret2/zapret2-installer.sh && sh /jffs/addons/zapret2/zapret2-installer.sh install
#
# Usage: zapret2-installer.sh {install|update|uninstall|status|menu}
# After install, run "zapret2" (symlink in /opt/bin if Entware is present) or this script with no args for the menu.

REPO="asaddon/Zapret-Reloaded"
BRANCH="merlin-support"
ADDON_DIR=/jffs/addons/zapret2
ENGINE_DIR=$ADDON_DIR/engine
SELF=$ADDON_DIR/zapret2-installer.sh
CTL=$ADDON_DIR/zapret2-merlin.sh
VERSION_FILE=$ADDON_DIR/version
TAG="#zapret2#"
TMP=/tmp/zapret2-install

say()  { echo "$*"; }
die()  { echo "ERROR: $*" >&2; rm -rf "$TMP"; exit 1; }
ask()  { printf '%s [y/N] ' "$1"; read -r a; [ "$a" = y ] || [ "$a" = Y ]; }

check_env()
{
	[ -n "$(nvram get buildno 2>/dev/null)" ] || die "this does not look like Asuswrt-Merlin"
	[ "$(nvram get jffs2_scripts)" = 1 ] || die "enable 'Enable JFFS custom scripts and configs' in Administration > System, then reboot and retry"
	[ -d /jffs ] && [ -w /jffs ] || die "/jffs is not writable"
	command -v curl >/dev/null 2>&1 || die "curl not found"
	command -v openssl >/dev/null 2>&1 || die "openssl not found (needed for checksum verification)"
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
	curl -fsSL --connect-timeout 15 "https://api.github.com/repos/$REPO/releases" 2>/dev/null \
		| grep -o '"tag_name": *"merlin-v[^"]*"' | head -1 | sed 's/.*"\(merlin-v[^"]*\)"/\1/'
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
		[ -f "$f.zapret2.bak" ] || cp -p "$f" "$f.zapret2.bak"
		# make sure we do not glue our line onto an unterminated last line
		[ -n "$(tail -c1 "$f")" ] && printf '\n' >> "$f"
		grep -q '^[[:space:]]*exit\b' "$f" && say "WARNING: $f contains an 'exit' line; zapret2 hook may not run. Move the '$TAG' line above it."
	fi
	chmod +x "$f"
	printf '%s\n' "$line" >> "$f"
}

hook_remove()
{
	# $1 = hook file name, $2 = command; removes only our exact line
	local f=/jffs/scripts/$1 line="$2 $TAG" tmp=/tmp/zapret2-hook.$$
	[ -f "$f" ] && grep -qxF "$line" "$f" || return 0
	grep -vxF "$line" "$f" > "$tmp"
	cat "$tmp" > "$f"   # rewrite in place, keeps permissions
	rm -f "$tmp"
}

hooks_remove()
{
	hook_remove services-start "$CTL boot"
	hook_remove firewall-start "$CTL fwrules"
}

fetch_and_install()
{
	local arch tag base pkg sum want got
	arch=$(detect_arch) || die "unsupported CPU architecture: $(uname -m)"
	tag=${1:-$(latest_tag)}
	[ -n "$tag" ] || die "no merlin release found for $REPO (has a merlin-v* tag been published?)"
	say "release $tag, architecture $arch"

	rm -rf "$TMP"; mkdir -p "$TMP" || die "cannot create $TMP"
	base="https://github.com/$REPO/releases/download/$tag"
	pkg="zapret2-merlin-$arch.tar.gz"
	curl -fsSL --connect-timeout 15 "$base/$pkg" -o "$TMP/$pkg" || die "download failed: $base/$pkg"
	curl -fsSL --connect-timeout 15 "$base/$pkg.sha256" -o "$TMP/$pkg.sha256" || die "checksum download failed"
	want=$(awk '{print $1}' "$TMP/$pkg.sha256")
	got=$(openssl dgst -sha256 "$TMP/$pkg" | awk '{print $NF}')
	[ -n "$want" ] && [ "$want" = "$got" ] || die "checksum mismatch, aborting"
	tar -xzf "$TMP/$pkg" -C "$TMP" || die "extract failed"

	local src="$TMP/zapret2-merlin"
	[ -x "$src/nfq2/nfqws2" ] || chmod +x "$src/nfq2/nfqws2"
	"$src/nfq2/nfqws2" --version >/dev/null 2>&1 || die "downloaded nfqws2 does not run on this router"

	# stop (without setting the 'disabled' flag), swap engine, restart
	local was_running=0
	[ -x "$CTL" ] && "$CTL" status 2>/dev/null | grep -q 'nfqws2: running' && was_running=1
	[ -x "$CTL" ] && "$CTL" stop temp >/dev/null 2>&1

	mkdir -p "$ADDON_DIR"
	rm -rf "$ENGINE_DIR"; mkdir -p "$ENGINE_DIR"
	for i in nfq2 lua files blockcheck2.sh blockcheck2.d common config.default LICENSE.txt; do
		[ -e "$src/$i" ] && cp -R "$src/$i" "$ENGINE_DIR/"
	done
	# merlin scripts live in the addon dir; user data (config, lists) is never overwritten
	for i in zapret2-merlin.sh blockcheck-run.sh ipfix-scan.sh; do
		[ -f "$src/merlin/$i" ] && { cp "$src/merlin/$i" "$ADDON_DIR/$i"; chmod +x "$ADDON_DIR/$i"; }
	done
	[ -f "$src/merlin/zapret2-installer.sh" ] && cp "$src/merlin/zapret2-installer.sh" "$SELF"
	chmod +x "$SELF" "$ENGINE_DIR/nfq2/nfqws2"
	echo "$tag" > "$VERSION_FILE"
	rm -rf "$TMP"

	hook_add services-start "$CTL boot"
	hook_add firewall-start "$CTL fwrules"
	[ -d /opt/bin ] && ln -sf "$SELF" /opt/bin/zapret2

	# first run writes the default config
	"$CTL" status >/dev/null 2>&1
	if [ "$was_running" = 1 ] || [ "$2" = start ]; then "$CTL" start; fi
}

do_install()
{
	check_env
	if [ -n "$(installed_version)" ]; then
		say "already installed ($(installed_version)); use 'update' to upgrade"
		return 0
	fi
	fetch_and_install "" start
	say "installed $(installed_version) and started. Run 'sh $SELF' for the menu."
}

do_update()
{
	check_env
	local cur new
	cur=$(installed_version); new=$(latest_tag)
	[ -n "$cur" ] || die "not installed"
	[ -n "$new" ] || die "could not query latest release"
	if [ "$cur" = "$new" ]; then say "already up to date ($cur)"; return 0; fi
	say "updating $cur -> $new"
	fetch_and_install "$new"
	say "updated to $(installed_version)"
}

do_uninstall()
{
	ask "Remove zapret2 and its firewall rules?" || return 0
	[ -x "$CTL" ] && "$CTL" stop temp >/dev/null 2>&1
	[ -x "$ADDON_DIR/ipfix-scan.sh" ] && "$ADDON_DIR/ipfix-scan.sh" cron-off >/dev/null 2>&1
	hooks_remove
	[ -L /opt/bin/zapret2 ] && rm -f /opt/bin/zapret2
	if ask "Also delete your config and lists in $ADDON_DIR?"; then
		rm -rf "$ADDON_DIR"
	else
		rm -rf "$ENGINE_DIR" "$VERSION_FILE" "$CTL" "$ADDON_DIR/blockcheck-run.sh" "$ADDON_DIR/ipfix-scan.sh"
	fi
	say "zapret2 removed"
}

do_status()
{
	say "version: $(installed_version)"
	[ -x "$CTL" ] && "$CTL" status
}

menu()
{
	while :; do
		echo
		echo "zapret2 for Merlin  [$(installed_version)]"
		echo " 1) Status         5) Check a site (ipfix-scan check)"
		echo " 2) Start          6) Edit config"
		echo " 3) Stop           7) Update"
		echo " 4) Restart        8) Uninstall"
		echo " e) Exit"
		printf '> '; read -r c
		case "$c" in
			1) do_status ;;
			2) "$CTL" start ;;
			3) "$CTL" stop ;;
			4) "$CTL" restart ;;
			5) printf 'domain: '; read -r d; "$ADDON_DIR/ipfix-scan.sh" check "$d" ;;
			6) ${EDITOR:-vi} "$ADDON_DIR/config"; ask "Restart now?" && "$CTL" restart ;;
			7) do_update ;;
			8) do_uninstall; [ -d "$ADDON_DIR" ] || exit 0 ;;
			e|E|q) exit 0 ;;
		esac
	done
}

case "$1" in
	install)   do_install ;;
	update)    do_update ;;
	uninstall) do_uninstall ;;
	status)    do_status ;;
	menu|"")   if [ -n "$(installed_version)" ]; then menu; else do_install; fi ;;
	*)         echo "Usage: $0 {install|update|uninstall|status|menu}"; exit 1 ;;
esac
