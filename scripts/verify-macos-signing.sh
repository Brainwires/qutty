#!/bin/sh
# Checks a signed Qutty.app carries its Developer ID provisioning profile and a keychain access
# group (what macOS needs before it makes Secure Enclave keys for Qutty's passkeys). Run by
# release.yml (the build and signing_check jobs) after `deno task desktop:package`. docs/signing.md.
#
#   sh scripts/verify-macos-signing.sh dist/Qutty.app
set -eu

APP="${1:?usage: verify-macos-signing.sh <Qutty.app>}"
PROFILE="$APP/Contents/embedded.provisionprofile"

[ -f "$PROFILE" ] || { echo "::error::$PROFILE is missing"; exit 1; }

DECODED="$(mktemp)"
trap 'rm -f "$DECODED"' EXIT
security cms -D -i "$PROFILE" -o "$DECODED"
echo "Embedded profile: \"$(plutil -extract Name raw -o - "$DECODED")\"" \
  "UUID $(plutil -extract UUID raw -o - "$DECODED")," \
  "expires $(plutil -extract ExpirationDate raw -o - "$DECODED")"

# `:-` prints the entitlements as an XML plist without the blob header.
ENTS="$(codesign -d --entitlements :- "$APP" 2> /dev/null)"
echo "Signed entitlements:"
echo "$ENTS"
case "$ENTS" in
  *"<key>keychain-access-groups</key>"*) ;;
  *) echo "::error::$APP is not signed with keychain-access-groups"; exit 1 ;;
esac
case "$ENTS" in
  *"<key>com.apple.application-identifier</key>"*) ;;
  *) echo "::error::$APP is not signed with com.apple.application-identifier"; exit 1 ;;
esac
echo "OK: $APP has its provisioning profile and a keychain access group"
