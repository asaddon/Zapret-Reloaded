#!/bin/sh
# Run blockcheck2 on the router with the bypass stopped, then ALWAYS restore zapret2.
# Usage: nohup sh blockcheck-run.sh >/dev/null 2>&1 &
# Env overrides: DOMAINS, CAP_SECONDS, SCANLEVEL

D=/jffs/addons/zapret2
SW=$D/zapret-switch.sh
Z2DIR=/opt/zapret/zapret2
LOG=/opt/zapret/blockcheck2-run2.log
SUMMARY=$D/blockcheck2-summary.txt
STATUS=$D/blockcheck2-status.txt

DOMAINS=${DOMAINS:-"pornhub.com xvideos.com xnxx.com"}
CAP_SECONDS=${CAP_SECONDS:-12600}
SCANLEVEL=${SCANLEVEL:-veryquick}

PREV_MODE=$(cat $D/mode 2>/dev/null || echo z1)
[ "$PREV_MODE" = off ] && PREV_MODE=z1

say() { echo "$(date '+%F %T') $*" >> $STATUS; }

restore()
{
	killall nfqws2 2>/dev/null
	say "restoring mode $PREV_MODE"
	echo "$PREV_MODE" > $D/mode
	$SW apply >> $STATUS 2>&1
	say "restored: $($SW status | tr '\n' ' ')"
}
trap restore EXIT

: > $STATUS
say "start. domains=$DOMAINS cap=${CAP_SECONDS}s scanlevel=$SCANLEVEL prev_mode=$PREV_MODE"

# blockcheck2 needs 'id' which Merlin lacks
mkdir -p /tmp/shim && printf '#!/bin/sh\necho 0\n' > /tmp/shim/id && chmod +x /tmp/shim/id
export PATH=/tmp/shim:$PATH

echo off > $D/mode
$SW apply >> $STATUS 2>&1
sleep 2

cd $Z2DIR || exit 1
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
sed -n '/SUMMARY/,$p' "$LOG" | cut -c1-300 > $SUMMARY
if [ ! -s $SUMMARY ]; then
	# no summary (killed early): keep the list of working strategies seen so far
	{ echo "NO SUMMARY (scan incomplete). working strategies seen so far:"
	  grep -A1 '^!!!!! AVAILABLE' "$LOG" | grep '^- curl' | cut -c1-300; } > $SUMMARY
fi
say "summary written to $SUMMARY ($(wc -l < $SUMMARY) lines)"
