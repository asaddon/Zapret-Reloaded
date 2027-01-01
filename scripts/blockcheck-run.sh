#!/bin/sh
# Run blockcheck2 on the router with the bypass stopped, then ALWAYS restore Zapret-Reloaded.
# Usage: nohup sh blockcheck-run.sh >/dev/null 2>&1 &
# Env overrides: DOMAINS, CAP_SECONDS, SCANLEVEL

D=/jffs/addons/zapret-reloaded
CTL=$D/zapret-reloaded.sh
ENGINEDIR=$( ADDON_DIR=$D; . "$D/config" 2>/dev/null; echo "$ZAPRET_DIR" )
[ -n "$ENGINEDIR" ] || ENGINEDIR="$D/engine"
LOG=/tmp/zapret-reloaded-blockcheck.log
SUMMARY=$D/blockcheck-summary.txt
STATUS=$D/blockcheck-status.txt

DOMAINS=${DOMAINS:-"pornhub.com xvideos.com xnxx.com paradisehill.cc"}
CAP_SECONDS=${CAP_SECONDS:-12600}
SCANLEVEL=${SCANLEVEL:-veryquick}

# remember whether Zapret-Reloaded was meant to be running
if [ -f $D/disabled ]; then WAS_ON=0; else WAS_ON=1; fi

say() { echo "$(date '+%F %T') $*" >> $STATUS; }

restore()
{
	ps | awk -v pat="$ENGINEDIR/zapret-reloaded" 'index($0, pat) && !/awk/ {print $1}' | while read -r p; do kill "$p" 2>/dev/null; done
	killall nfqws2 2>/dev/null
	if [ $WAS_ON = 1 ]; then
		say "restoring Zapret-Reloaded"
		$CTL start >> $STATUS 2>&1
	else
		say "Zapret-Reloaded was disabled before the scan, leaving it stopped"
	fi
	say "state: $($CTL status | head -2 | tr '\n' ' ')"
}
PIDFILE=/tmp/zapret-reloaded-blockcheck.pid
if [ -f $PIDFILE ] && kill -0 "$(cat $PIDFILE)" 2>/dev/null; then echo "scan already running"; exit 1; fi
echo $$ > $PIDFILE
trap 'restore; rm -f $PIDFILE' EXIT
trap 'kill $BC 2>/dev/null; exit 1' INT TERM HUP

: > $STATUS
say "start. domains=$DOMAINS cap=${CAP_SECONDS}s scanlevel=$SCANLEVEL was_on=$WAS_ON"

# blockcheck2 needs 'id' which the router firmware lacks
mkdir -p /tmp/shim && printf '#!/bin/sh\necho 0\n' > /tmp/shim/id && chmod +x /tmp/shim/id
export PATH=/tmp/shim:$PATH

$CTL stop temp >> $STATUS 2>&1
sleep 2

NFQWS2="$ENGINEDIR/zapret-reloaded"
[ -x "$NFQWS2" ] || NFQWS2="$ENGINEDIR/nfq2/nfqws2"
MDIG="$ENGINEDIR/zapret-reloaded-mdig"
[ -x "$MDIG" ] || MDIG="$ENGINEDIR/mdig/mdig"

cd $ENGINEDIR || exit 1
NFQWS2="$NFQWS2" MDIG="$MDIG" \
BATCH=1 DOMAINS="$DOMAINS" IPVS=4 ENABLE_HTTP=0 ENABLE_HTTPS_TLS12=1 ENABLE_HTTPS_TLS13=1 \
ENABLE_HTTP3=0 REPEATS=1 SCANLEVEL=$SCANLEVEL CURL_MAX_TIME=3 ./blockcheck2.sh > $LOG 2>&1 &
BC=$!
say "blockcheck2 pid $BC"

waited=0
while kill -0 $BC 2>/dev/null; do
	if [ $waited -ge $CAP_SECONDS ]; then
		say "time cap reached, killing blockcheck2"
		kill -TERM $BC
		sleep 3
		kill -KILL $BC 2>/dev/null
		break
	fi
	sleep 20
	waited=$((waited+20))
done

say "blockcheck2 ended after ${waited}s"
sed -n '/SUMMARY/,$p' "$LOG" > $SUMMARY
if [ ! -s $SUMMARY ]; then
	# no summary (killed early): keep the list of working strategies seen so far
	{ echo "NO SUMMARY (scan incomplete). working strategies seen so far:"
	  grep -A1 '^!!!!! AVAILABLE' "$LOG" | grep '^- curl'; } > $SUMMARY
fi
say "summary written to $SUMMARY ($(wc -l < $SUMMARY) lines)"
