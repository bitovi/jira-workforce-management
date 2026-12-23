#!/bin/sh
# Switches manifest.yml between the standard scope list (tests 1-9, 11, 12) and
# the scope map with allowImpersonation (test 10 only, a separate deploy).
#   ./scripts/manifest-mode.sh impersonation   # before deploying for test 10
#   ./scripts/manifest-mode.sh standard        # afterwards
# Both files are kept in git; manifest.yml is always a copy of one of them.
set -e
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
case "$1" in
  standard) src="$APP_DIR/manifests/standard.yml" ;;
  impersonation) src="$APP_DIR/manifests/impersonation.yml" ;;
  *) echo "usage: $0 standard|impersonation" >&2; exit 1 ;;
esac
cp "$src" "$APP_DIR/manifest.yml"
echo "manifest.yml now uses $(basename "$src"). Deploy, then have the admin re-approve the scopes."
