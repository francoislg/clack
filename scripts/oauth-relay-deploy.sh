#!/bin/bash
# Provisions and deploys the OAuth relay (docs/oauth-relay.md) to Cloud Run.
#
# Usage: scripts/oauth-relay-deploy.sh [--provision] [--redeploy] [--dry-run]
#   --provision  create the missing service account, network, subnet and log exclusion first
#   --redeploy   deploy even when the relay already runs the committed HEAD
#   --dry-run    print what would run and change nothing
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/gce-common.sh"
cd "$PROJECT_DIR"
PROJECT_ID="$PROJECT_ID" AR_REGION="$AR_REGION" AR_REPO="$AR_REPO" exec npx tsx scripts/oauthRelay/main.ts "$@"
