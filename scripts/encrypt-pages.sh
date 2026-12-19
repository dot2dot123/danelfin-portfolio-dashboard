#!/usr/bin/env bash
# Rebuild cleartext pages with embedded data, then encrypt each page for GitHub Pages
# with scripts/encrypt-multi.mjs (AES-256-GCM envelope encryption, PBKDF2 key slots).
#
# Passwords:
#   - Master (Gary): env var DANELFIN_PRIVATE_DASHBOARD_PASSWORD -> unlocks ALL pages.
#   - OTW-only:      /home/box/agent-data/secrets/danelfin-otw-password
#                    (override path with DANELFIN_OTW_PASSWORD_FILE) -> unlocks ONLY /otw/.
# Passwords are never hardcoded, printed, or passed on a command line.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

if [[ -z "${DANELFIN_PRIVATE_DASHBOARD_PASSWORD:-}" ]]; then
  echo "DANELFIN_PRIVATE_DASHBOARD_PASSWORD is not set or empty." >&2
  exit 1
fi

OTW_PASS_FILE="${DANELFIN_OTW_PASSWORD_FILE:-/home/box/agent-data/secrets/danelfin-otw-password}"
if [[ ! -f "$OTW_PASS_FILE" ]]; then
  echo "Missing OTW-only password file: $OTW_PASS_FILE" >&2
  exit 1
fi
OTW_PASSWORD="$(tr -d '\r\n' < "$OTW_PASS_FILE")"
if [[ -z "$OTW_PASSWORD" ]]; then
  echo "OTW-only password file is empty: $OTW_PASS_FILE" >&2
  exit 1
fi

if [[ ! -d src/data ]] || [[ ! -f src/data/meta.json ]]; then
  echo "Missing src/data build inputs. Weekly refresh must write JSON there first." >&2
  exit 1
fi

echo "Building cleartext pages with embedded data…"
node scripts/build-embed.mjs

export DANELFIN_MASTER_PW="$DANELFIN_PRIVATE_DASHBOARD_PASSWORD"
export DANELFIN_OTW_PW="$OTW_PASSWORD"
unset OTW_PASSWORD

echo "Encrypting pages…"
# Master password ONLY
node scripts/encrypt-multi.mjs "build/clear/index.html"           "$ROOT/index.html"           DANELFIN_MASTER_PW
node scripts/encrypt-multi.mjs "build/clear/swb/index.html"       "$ROOT/swb/index.html"       DANELFIN_MASTER_PW
node scripts/encrypt-multi.mjs "build/clear/new-jette/index.html" "$ROOT/new-jette/index.html" DANELFIN_MASTER_PW
# Master password + OTW-only password
node scripts/encrypt-multi.mjs "build/clear/otw/index.html"       "$ROOT/otw/index.html"       DANELFIN_MASTER_PW DANELFIN_OTW_PW

unset DANELFIN_MASTER_PW DANELFIN_OTW_PW

mkdir -p "$ROOT/data"
cat > "$ROOT/data/README.md" << 'STUB'
# Data

Recommendation JSON is **not** published as plaintext.

Weekly refresh embeds actions + meta into each page’s HTML, then encrypts the HTML.
After you unlock a page with an authorized password, the dashboard reads embedded data in-browser.

Public stubs only — no ticker recommendations here.
STUB
rm -f "$ROOT/data/"*-actions.json "$ROOT/data/actions.json" "$ROOT/data/meta.json" 2>/dev/null || true

echo "Done. Cleartext build left in build/clear/ (gitignored)."
