#!/bin/sh
# Build, sign and install Qutty into /Applications in one command:
#   deno task install
# Signing identity: a "Developer ID Application" certificate if the keychain has one, otherwise
# "Apple Development" (fine for this Mac). Notarizes only when DENEXT_NOTARY_PROFILE (or the
# DENEXT_NOTARY_KEY/_KEY_ID/_ISSUER API key) is set, which needs a Developer ID certificate.
set -eu
cd "$(dirname "$0")/.."

pick() { security find-identity -v -p codesigning | sed -n "s/.*\"\($1[^\"]*\)\".*/\1/p" | head -1; }
ID="${DENEXT_CODESIGN_IDENTITY:-$(pick 'Developer ID Application')}"
[ -n "$ID" ] || ID="$(pick 'Apple Development')"
[ -n "$ID" ] || { echo "No code-signing identity in the keychain." >&2; exit 1; }
echo "Signing with: $ID"

# Notarization: an App Store Connect API key described in ~/.appstoreconnect/notary.env
# (DENEXT_NOTARY_PROFILE=<notarytool keychain profile>), kept out of the repo.
NOTARY_ENV="${NOTARY_ENV:-$HOME/.appstoreconnect/notary.env}"
case "$ID" in
  "Developer ID Application"*)
    if [ -f "$NOTARY_ENV" ]; then
      NOTARY_PERM="$(stat -f '%Lp' "$NOTARY_ENV")"
      case "$NOTARY_PERM" in
        600|400) ;;
        *)
          echo "Refusing to source $NOTARY_ENV with mode $NOTARY_PERM (run: chmod 600 \"$NOTARY_ENV\")" >&2
          exit 1 ;;
      esac
      set -a; . "$NOTARY_ENV"; set +a
      echo "Notarizing with profile ${DENEXT_NOTARY_PROFILE:-?}"
    fi ;;
esac

DENEXT_CODESIGN_IDENTITY="$ID" deno task desktop:package

APP="dist/Qutty.app"
codesign --verify --deep --strict "$APP"
spctl -a -t exec -vv "$APP" || echo "(Gatekeeper: not notarized; it still runs on this Mac)"

DEST="/Applications/Qutty.app"
if pgrep -f "/Applications/Qutty.app/" >/dev/null 2>&1; then
  osascript -e 'tell application id "org.qutty.Qutty" to quit' 2>/dev/null || true
  i=0
  while pgrep -f "/Applications/Qutty.app/" >/dev/null 2>&1 && [ "$i" -lt 20 ]; do
    sleep 0.25
    i=$((i + 1))
  done
  pkill -f "/Applications/Qutty.app/" 2>/dev/null || true
fi

STAGE="/Applications/.Qutty.app.new.$$"
BACKUP="/Applications/.Qutty.app.old.$$"
trap 'rm -rf "$STAGE"' EXIT
rm -rf "$STAGE" "$BACKUP"
ditto "$APP" "$STAGE"
if [ -d "$DEST" ]; then
  mv "$DEST" "$BACKUP"
fi
if ! mv "$STAGE" "$DEST"; then
  [ -d "$BACKUP" ] && mv "$BACKUP" "$DEST"
  exit 1
fi
rm -rf "$BACKUP"
trap - EXIT
echo "Installed $DEST"
