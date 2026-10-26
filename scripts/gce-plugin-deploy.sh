#!/bin/bash
# Deploy an external plugin's committed HEAD to the VM's persistent data disk.
# Builds HEAD in a clean temp checkout (uncommitted work never ships; installs
# run without lifecycle scripts), then writes the built entry to
# data/plugins/<name>/index.js plus a .deployed.json record of the commit.
# Refuses a commit the VM already runs unless --redeploy, a VM folder with no
# deploy record unless --replace, an entry outside the build, and symlinks on
# the VM write path; replaces an existing entry only when its VM copy is
# unchanged since the plan. Never deletes. The VM stage is scripts/pluginDeploy/deploy.ts.
set -eo pipefail

usage() {
    cat <<'EOF'
Usage: scripts/gce-plugin-deploy.sh <plugin-repo-dir> [--name N] [--entry PATH] [--redeploy] [--replace] [--dry-run]

  --name N       Plugin folder name on the VM (default: package.json name, scope dropped).
  --entry PATH   Built entry file, relative to the repo (default: dist/index.js).
  --redeploy     Deploy again a commit the VM already runs.
  --replace      Overwrite a VM plugin folder that has no deploy record.
  --dry-run      Show the plan; write nothing.
  -h, --help     Show this help.
EOF
}

REPO_DIR=""
ENTRY="dist/index.js"
EXTRA_ARGS=()
while [ $# -gt 0 ]; do
    case "$1" in
        -h|--help) usage; exit 0 ;;
        --name)
            [ $# -ge 2 ] || { echo "✗ --name needs a value" >&2; exit 1; }
            EXTRA_ARGS+=(--name "$2"); shift 2 ;;
        --entry)
            [ $# -ge 2 ] || { echo "✗ --entry needs a value" >&2; exit 1; }
            ENTRY="$2"; shift 2 ;;
        --redeploy|--replace|--dry-run) EXTRA_ARGS+=("$1"); shift ;;
        -*) echo "✗ Unknown flag: $1" >&2; usage >&2; exit 1 ;;
        *)
            [ -z "$REPO_DIR" ] || { echo "✗ Only one plugin repo directory allowed" >&2; exit 1; }
            REPO_DIR="$1"; shift ;;
    esac
done
[ -n "$REPO_DIR" ] || { usage >&2; exit 1; }

# --- Local stage: build the committed HEAD, before touching any VM setting ---

if ! git -C "$REPO_DIR" rev-parse --verify HEAD >/dev/null 2>&1; then
    echo "✗ $REPO_DIR is not a git repository or has no commit" >&2
    exit 1
fi
if [ -n "$(git -C "$REPO_DIR" status --porcelain)" ]; then
    echo "⚠ $REPO_DIR has uncommitted changes; only the committed HEAD is deployed."
fi
COMMIT="$(git -C "$REPO_DIR" rev-parse HEAD)"

BUILD_DIR="$(mktemp -d)"
trap 'rm -rf "$BUILD_DIR"' EXIT

git -C "$REPO_DIR" archive HEAD | tar -x -C "$BUILD_DIR"

if [ -f "$BUILD_DIR/pnpm-lock.yaml" ]; then
    (cd "$BUILD_DIR" && pnpm install --frozen-lockfile --ignore-scripts && pnpm run build) \
        || { echo "✗ The plugin install or build failed; nothing was deployed" >&2; exit 1; }
elif [ -f "$BUILD_DIR/package-lock.json" ]; then
    (cd "$BUILD_DIR" && npm ci --ignore-scripts && npm run build) \
        || { echo "✗ The plugin install or build failed; nothing was deployed" >&2; exit 1; }
else
    echo "✗ No lockfile at HEAD: expected pnpm-lock.yaml or package-lock.json" >&2
    exit 1
fi

if [ ! -f "$BUILD_DIR/$ENTRY" ]; then
    echo "✗ The build produced no entry file: $ENTRY" >&2
    exit 1
fi

# --- VM stage ---

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
source "$SCRIPT_DIR/gce-common.sh"

require_settings
require_instance

export GCE_INSTANCE="$INSTANCE_NAME" GCE_ZONE="$ZONE" GCE_DATA_MOUNT="$DATA_MOUNT_POINT" GCE_PROJECT_DIR="$PROJECT_DIR"
cd "$PROJECT_DIR"
# Not exec: the EXIT trap must still remove the build dir afterwards.
status=0
npx tsx scripts/pluginDeploy/deploy.ts --built "$BUILD_DIR" --entry "$ENTRY" --commit "$COMMIT" \
    ${EXTRA_ARGS[@]+"${EXTRA_ARGS[@]}"} || status=$?
exit "$status"
