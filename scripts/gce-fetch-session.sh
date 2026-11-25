#!/bin/bash
# Fetch a single Clack session (Q&A and/or worker) plus its SDK JSONL from the
# GCE VM into ./data/.debug-sessions/<id>/. Non-destructive — never touches the
# rest of local ./data/.
#
# A link or channel/thread pair is matched against data/sessions/ by channel and
# thread. When no Q&A session matches (e.g. a link to Clack's error-report DM to
# the owner, which is a notification and not the conversation), the link's ts is
# matched against data/error-reports/<sessionId>-<ms>.json: the report closest to
# the ts (within ±10 s) names the session, and the report is fetched with it.
# --session fetches data/sessions/<sessionId>/ directly (the id shown under
# "Session ID" in the error-report DM).
# Tester runs (data/worktree-sessions/<dir>/tester-runs/<runId>.json and .log) in
# the link's channel are fetched with their transcript when their start message is
# the linked message or one of their clips was uploaded within 30 s of the link ts.
#
# Output dir: data/.debug-sessions/<sessionId>/ with --session, otherwise
# data/.debug-sessions/<channelId>-<threadTs>/.
#
# Usage:
#   scripts/gce-fetch-session.sh <slack-permalink>
#   scripts/gce-fetch-session.sh <channelId> <threadTs>
#   scripts/gce-fetch-session.sh --session <sessionId>
#
# Examples:
#   scripts/gce-fetch-session.sh 'https://example.slack.com/archives/D0EXAMPLE/p1700000060503939'
#   scripts/gce-fetch-session.sh 'https://example.slack.com/archives/C0EXAMPLE/p1700000000123456?thread_ts=1700000000.123456'
#   scripts/gce-fetch-session.sh --session C0EXAMPLE-1700000000-123-U0EXAMPLE-1700000000500

set -e

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/gce-common.sh"

# ============================================
# Parse args
# ============================================
CHANNEL=""
THREAD_TS=""
MSG_TS=""
SESSION_ID=""

usage() {
    echo -e "${RED}Usage:${NC}"
    echo "  $0 <slack-permalink>"
    echo "  $0 <channelId> <threadTs>"
    echo "  $0 --session <sessionId>"
    exit 1
}

if [ "$#" -eq 2 ] && [ "$1" = "--session" ]; then
    SESSION_ID="$2"
    if ! [[ "$SESSION_ID" =~ ^[A-Za-z0-9._-]+$ ]]; then
        echo -e "${RED}Invalid session id:${NC} $SESSION_ID"
        exit 1
    fi
elif [ "$#" -eq 1 ]; then
    URL="$1"
    CHANNEL=$(echo "$URL" | sed -nE 's|.*/archives/([^/?]+).*|\1|p')
    THREAD_TS=$(echo "$URL" | sed -nE 's|.*[?&]thread_ts=([0-9.]+).*|\1|p')
    PNUM=$(echo "$URL" | sed -nE 's|.*/p([0-9]{16}).*|\1|p')
    if [ -n "$PNUM" ]; then
        MSG_TS="${PNUM:0:10}.${PNUM:10}"
    fi
    if [ -z "$THREAD_TS" ]; then
        THREAD_TS="$MSG_TS"
    fi
elif [ "$#" -eq 2 ]; then
    CHANNEL="$1"
    THREAD_TS="$2"
fi

if [ -z "$SESSION_ID" ] && { [ -z "$CHANNEL" ] || [ -z "$THREAD_TS" ]; }; then
    usage
fi

# Every value below is pasted into the remote script, so only safe characters pass.
if [ -z "$SESSION_ID" ]; then
    if ! [[ "$CHANNEL" =~ ^[A-Za-z0-9._-]+$ ]]; then
        echo -e "${RED}Invalid channel id:${NC} $CHANNEL"
        exit 1
    fi
    if ! [[ "$THREAD_TS" =~ ^[0-9]+\.[0-9]+$ ]]; then
        echo -e "${RED}Invalid thread ts:${NC} $THREAD_TS"
        exit 1
    fi
fi

if [ -n "$SESSION_ID" ]; then
    echo -e "${BLUE}Session: ${NC}$SESSION_ID"
else
    echo -e "${BLUE}Channel: ${NC}$CHANNEL"
    echo -e "${BLUE}Thread:  ${NC}$THREAD_TS"
fi
echo ""

require_settings
require_instance

THREAD_PREFIX="${THREAD_TS/./-}"
if [ -n "$SESSION_ID" ]; then
    OUT_ID="$SESSION_ID"
else
    OUT_ID="${CHANNEL}-${THREAD_PREFIX}"
fi
OUT_DIR="$PROJECT_DIR/data/.debug-sessions/$OUT_ID"
mkdir -p "$OUT_DIR"

# ============================================
# Remote script (runs on the VM in one ssh round-trip).
# Discovers matching session dirs + their SDK JSONLs, tars to stdout.
# Manifest goes to stderr so it shows in the local terminal.
# ============================================
REMOTE_CMD=$(cat <<REMOTE
set -e
CHANNEL='$CHANNEL'
THREAD_TS='$THREAD_TS'
THREAD_PREFIX='$THREAD_PREFIX'
MSG_TS='$MSG_TS'
SESSION_ID='$SESSION_ID'
ROOT='$DATA_MOUNT_POINT'

QA_DIRS=""
REPORT_REL=""
RESOLVED_BY_ID=""

if [ -n "\$SESSION_ID" ]; then
    # --session: fetch the named session dir directly.
    if sudo test -d "\$ROOT/data/sessions/\$SESSION_ID"; then
        QA_DIRS="\$SESSION_ID"
        RESOLVED_BY_ID=1
    else
        echo "=== No session dir data/sessions/\$SESSION_ID ===" >&2
    fi
else
    # 1. Fast path: dir-prefix match (works when session messageTs == threadTs)
    QA_DIRS=\$(sudo ls "\$ROOT/data/sessions/" 2>/dev/null | grep "^\${CHANNEL}-\${THREAD_PREFIX}" || true)

    # 2. Fallback: grep context.json for the exact threadTs field. Needed for DMs
    #    where the session was created by a reply in the thread (messageTs != threadTs).
    if [ -z "\$QA_DIRS" ]; then
        MATCHES=\$(sudo grep -lE "\"threadTs\"[[:space:]]*:[[:space:]]*\"\${THREAD_TS}\"" \
            \$(sudo ls -d \$ROOT/data/sessions/\${CHANNEL}-*/context.json 2>/dev/null) 2>/dev/null || true)
        for m in \$MATCHES; do
            QA_DIRS="\$QA_DIRS \$(basename \$(dirname \$m))"
        done
    fi

    # 3. Error-report fallback: the link may point at Clack's error-report DM to
    #    the owner. Match the link's ts against data/error-reports/<sessionId>-<ms>.json
    #    (closest report within ±10 s) and use the session it names.
    if [ -z "\$QA_DIRS" ] && sudo test -d "\$ROOT/data/error-reports"; then
        LINK_TS="\${MSG_TS:-\$THREAD_TS}"
        LINK_FRAC="\${LINK_TS#*.}000"
        LINK_MS=\$(( 10#\${LINK_TS%%.*} * 1000 + 10#\${LINK_FRAC:0:3} ))
        BEST_FILE=""
        BEST_DIFF=10001
        for f in \$(sudo ls "\$ROOT/data/error-reports/" 2>/dev/null | grep -E -- '-[0-9]+\.json\$' || true); do
            MS=\$(echo "\$f" | sed -nE 's/.*-([0-9]+)\.json\$/\1/p')
            if [ -z "\$MS" ]; then continue; fi
            DIFF=\$(( 10#\$MS - LINK_MS ))
            if [ "\$DIFF" -lt 0 ]; then DIFF=\$(( -DIFF )); fi
            if [ "\$DIFF" -lt "\$BEST_DIFF" ]; then
                BEST_DIFF=\$DIFF
                BEST_FILE=\$f
            fi
        done
        if [ -n "\$BEST_FILE" ]; then
            RF="\$ROOT/data/error-reports/\$BEST_FILE"
            RID=\$(sudo grep -oE '"sessionId"[[:space:]]*:[[:space:]]*"[^"]+"' "\$RF" | sed -E 's/.*"([^"]+)"\$/\1/' | head -1)
            if [ -n "\$RID" ] && echo "\$RID" | grep -qE '^[A-Za-z0-9._-]+\$' \
                && sudo test -d "\$ROOT/data/sessions/\$RID"; then
                QA_DIRS="\$RID"
                REPORT_REL="data/error-reports/\$BEST_FILE"
                RESOLVED_BY_ID=1
                echo "=== Link resolved through error report \$REPORT_REL (\${BEST_DIFF} ms from link ts) → session \$RID ===" >&2
            else
                echo "=== Error report \$BEST_FILE matched the link ts but names no session dir (sessionId: \${RID:-none}) ===" >&2
            fi
        fi
    fi

    if [ -z "\$QA_DIRS" ]; then
        PARTIAL=\$(sudo ls "\$ROOT/data/sessions/" 2>/dev/null | grep "^\${CHANNEL}-" | tail -10 || true)
        if [ -n "\$PARTIAL" ]; then
            {
                echo "=== No exact match for thread \$THREAD_TS ==="
                echo "Most recent sessions for channel \$CHANNEL (up to 10):"
                echo "\$PARTIAL"
                echo "============================================="
            } >&2
        fi
    fi
fi

# A session resolved by id (--session or error report) supplies the channel and
# thread for the worker-session match from its own context.json.
if [ -n "\$RESOLVED_BY_ID" ]; then
    F="\$ROOT/data/sessions/\$QA_DIRS/context.json"
    if sudo test -f "\$F"; then
        CHANNEL=\$(sudo grep -oE '"channelId"[[:space:]]*:[[:space:]]*"[^"]+"' "\$F" | sed -E 's/.*"([^"]+)"\$/\1/' | head -1)
        THREAD_TS=\$(sudo grep -oE '"threadTs"[[:space:]]*:[[:space:]]*"[^"]+"' "\$F" | sed -E 's/.*"([^"]+)"\$/\1/' | head -1)
    fi
fi

WORKER_DIRS=""
if [ -n "\$CHANNEL" ] && [ -n "\$THREAD_TS" ] && sudo test -d "\$ROOT/data/worktree-sessions"; then
    for sd in \$(sudo ls "\$ROOT/data/worktree-sessions/"); do
        F="\$ROOT/data/worktree-sessions/\$sd/state.json"
        if sudo test -f "\$F" \
            && sudo grep -q "\"channel\"[[:space:]]*:[[:space:]]*\"\${CHANNEL}\"" "\$F" \
            && sudo grep -q "\"threadTs\"[[:space:]]*:[[:space:]]*\"\${THREAD_TS}\"" "\$F"; then
            WORKER_DIRS="\$WORKER_DIRS \$sd"
        fi
    done
fi

SDK_IDS=""
for d in \$QA_DIRS; do
    F="\$ROOT/data/sessions/\$d/context.json"
    if sudo test -f "\$F"; then
        ID=\$(sudo grep -oE '"sdkSessionId"[[:space:]]*:[[:space:]]*"[^"]+"' "\$F" | sed -E 's/.*"([^"]+)"\$/\1/' | head -1)
        if [ -n "\$ID" ]; then
            SDK_IDS="\$SDK_IDS \$ID"
        fi
    fi
done

# Tester runs in CHANNEL match by startMessageTs, or by a clip uploaded within
# 30 s of the link ts.
TESTER_REL=""
LINK_TS="\${MSG_TS:-\$THREAD_TS}"
if [ -n "\$CHANNEL" ] && echo "\$LINK_TS" | grep -qE '^[0-9]+\.[0-9]+\$' \
    && sudo test -d "\$ROOT/data/worktree-sessions"; then
    LINK_FRAC="\${LINK_TS#*.}000"
    LINK_MS=\$(( 10#\${LINK_TS%%.*} * 1000 + 10#\${LINK_FRAC:0:3} ))
    for tf in \$(sudo find "\$ROOT/data/worktree-sessions" -mindepth 3 -maxdepth 3 -path '*/tester-runs/*.json' -type f 2>/dev/null || true); do
        if ! sudo grep -q "\"channel\"[[:space:]]*:[[:space:]]*\"\${CHANNEL}\"" "\$tf"; then continue; fi
        REASON=""
        ST=\$(sudo grep -oE '"startMessageTs"[[:space:]]*:[[:space:]]*"[^"]+"' "\$tf" | sed -E 's/.*"([^"]+)"\$/\1/' | head -1 || true)
        if [ -n "\$ST" ] && { [ "\$ST" = "\$LINK_TS" ] || [ "\$ST" = "\$THREAD_TS" ]; }; then
            REASON="start message"
        else
            BEST_CLIP=30001
            for iso in \$(sudo grep -oE '"uploadedAt"[[:space:]]*:[[:space:]]*"[^"]+"' "\$tf" | sed -E 's/.*"([^"]+)"\$/\1/' || true); do
                if ! echo "\$iso" | grep -qE '^[0-9T:.Z+-]+\$'; then continue; fi
                CLIP_MS=\$(date -u -d "\$iso" +%s%3N 2>/dev/null || true)
                if ! echo "\$CLIP_MS" | grep -qE '^[0-9]+\$'; then continue; fi
                DIFF=\$(( 10#\$CLIP_MS - LINK_MS ))
                if [ "\$DIFF" -lt 0 ]; then DIFF=\$(( -DIFF )); fi
                if [ "\$DIFF" -lt "\$BEST_CLIP" ]; then BEST_CLIP=\$DIFF; fi
            done
            if [ "\$BEST_CLIP" -le 30000 ]; then
                REASON="clip within \${BEST_CLIP} ms"
            fi
        fi
        if [ -z "\$REASON" ]; then continue; fi
        REL="\${tf#\$ROOT/}"
        echo "=== Tester run \$REL matched (\$REASON) ===" >&2
        TESTER_REL="\$TESTER_REL \$REL"
        if sudo test -f "\${tf%.json}.log"; then
            TESTER_REL="\$TESTER_REL \${REL%.json}.log"
        fi
        TID=\$(sudo grep -oE '"sdkSessionId"[[:space:]]*:[[:space:]]*"[^"]+"' "\$tf" | sed -E 's/.*"([^"]+)"\$/\1/' | head -1 || true)
        if [ -n "\$TID" ] && echo "\$TID" | grep -qE '^[A-Za-z0-9._-]+\$'; then
            SDK_IDS="\$SDK_IDS \$TID"
        fi
    done
fi

JSONL_REL=""
if [ -n "\$SDK_IDS" ] && sudo test -d "\$ROOT/data/.claude/projects"; then
    for id in \$SDK_IDS; do
        while IFS= read -r p; do
            JSONL_REL="\$JSONL_REL \${p#\$ROOT/}"
        done < <(sudo find "\$ROOT/data/.claude/projects" -name "\${id}.jsonl" 2>/dev/null || true)
    done
fi

{
    echo "=== Fetch manifest ==="
    echo "Q&A sessions:    \$QA_DIRS"
    echo "Worker sessions: \$WORKER_DIRS"
    echo "SDK JSONLs:      \$JSONL_REL"
    echo "Error report:    \$REPORT_REL"
    echo "Tester runs:     \$TESTER_REL"
    echo "======================"
} >&2

TAR_LIST=""
for d in \$QA_DIRS; do TAR_LIST="\$TAR_LIST data/sessions/\$d"; done
for d in \$WORKER_DIRS; do TAR_LIST="\$TAR_LIST data/worktree-sessions/\$d"; done
for t in \$TESTER_REL; do TAR_LIST="\$TAR_LIST \$t"; done
for j in \$JSONL_REL; do TAR_LIST="\$TAR_LIST \$j"; done
if [ -n "\$REPORT_REL" ]; then TAR_LIST="\$TAR_LIST \$REPORT_REL"; fi

if [ -z "\$TAR_LIST" ]; then
    echo "NO_MATCH" >&2
    exit 2
fi

sudo tar -C "\$ROOT" -cf - \$TAR_LIST
REMOTE
)

echo -e "${YELLOW}Fetching from VM...${NC}"

set +e
gce_ssh \
    --command="$REMOTE_CMD" \
    | tar -C "$OUT_DIR" -xf -
SSH_RESULT=${PIPESTATUS[0]}
set -e

if [ "$SSH_RESULT" = "2" ]; then
    echo -e "${RED}✗ No matching session found on VM${NC}"
    rmdir "$OUT_DIR" 2>/dev/null || true
    exit 2
elif [ "$SSH_RESULT" != "0" ]; then
    echo -e "${RED}✗ Fetch failed (exit $SSH_RESULT)${NC}"
    exit 1
fi

echo ""
echo -e "${GREEN}✓ Extracted to data/.debug-sessions/$OUT_ID/${NC}"
echo ""
echo "Contents:"
( cd "$OUT_DIR" && find . -type f | sort )
