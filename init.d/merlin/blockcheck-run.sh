#!/bin/sh
# Run blockcheck2 on the router with the bypass stopped, then ALWAYS restore zapret2.
# Usage: nohup sh blockcheck-run.sh >/dev/null 2>&1 &
# Env overrides: DOMAINS, CAP_SECONDS, SCANLEVEL

D=/jffs/addons/zapret2
Z2=$D/zapret2-merlin.sh
Z2DIR=$D/engine
LOG=/tmp/blockcheck2-run.log
SUMMARY=$D/blockcheck2-summary.txt
STATUS=$D/blockcheck2-status.txt

DOMAINS=${DOMAINS:-"pornhub.com xvideos.com xnxx.com"}
CAP_SECONDS=${CAP_SECONDS:-12600}
SCANLEVEL=${SCANLEVEL:-veryquick}

# remember whether zapret2 was meant to be running
if [ -f $D/disabled ]; then WAS_ON=0; else WAS_ON=1; fi

say() { echo "$(date '+%F %T') $*" >> $STATUS; }

restore()
{
	killall nfqws2 2>/dev/null
	if [ $WAS_ON = 1 ]; then
		say "restoring zapret2"
		$Z2 start >> $STATUS 2>&1
	else
		say "zapret2 was disabled before the scan, leaving it stopped"
	fi
	say "state: $($Z2 status | head -2 | tr '\n' ' ')"
}
PIDFILE=/tmp/zapret2-blockcheck.pid
if [ -f $PIDFILE ] && kill -0 "$(cat $PIDFILE)" 2>/dev/null; then echo "scan already running"; exit 1; fi
echo $$ > $PIDFILE
trap 'restore; rm -f $PIDFILE' EXIT
trap 'kill $BC 2>/dev/null; exit 1' INT TERM HUP

: > $STATUS
say "start. domains=$DOMAINS cap=${CAP_SECONDS}s scanlevel=$SCANLEVEL zapret2_was_on=$WAS_ON"

# blockcheck2 needs 'id' which Merlin lacks
mkdir -p /tmp/shim && printf '#!/bin/sh\necho 0\n' > /tmp/shim/id && chmod +x /tmp/shim/id
export PATH=/tmp/shim:$PATH

$Z2 stop temp >> $STATUS 2>&1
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
sed -n '/SUMMARY/,$p' "$LOG" > $SUMMARY
if [ ! -s $SUMMARY ]; then
	# no summary (killed early): keep the list of working strategies seen so far
	{ echo "NO SUMMARY (scan incomplete). working strategies seen so far:"
	  grep -A1 '^!!!!! AVAILABLE' "$LOG" | grep '^- curl'; } > $SUMMARY
fi
say "summary written to $SUMMARY ($(wc -l < $SUMMARY) lines)"
