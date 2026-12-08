# macOS signing and the provisioning profile

Qutty's passkeys (docs/browser.md) keep their private keys in the Secure
Enclave. macOS makes Secure Enclave keys only for an app signed with a keychain
access group, and a Developer ID app may carry one only with an embedded
**Developer ID provisioning profile** that grants it. The release does this on
its own; nothing is done by hand in Xcode or the developer portal.

## What the release does

`.github/actions/macos-signing` (used by `release.yml`'s `build` and
`signing_check` jobs):

1. Imports the Developer ID Application certificate (`MACOS_CERT_P12`,
   `MACOS_CERT_PASSWORD`) and stores the notary credentials (`NOTARY_KEY_P8`,
   `NOTARY_KEY_ID`, `NOTARY_ISSUER`) in a throwaway keychain.
2. Runs `scripts/apple-profile.ts` with the same App Store Connect API key. It
   finds the bundle ID `org.qutty.Qutty` and the imported certificate (by serial
   number), and reuses the `MAC_APP_DIRECT` profile named "Qutty Developer ID"
   while it is ACTIVE and has more than 30 days left. Otherwise it deletes the
   profiles of that name and makes a new one.
3. Writes the entitlements to sign with:
   `keychain-access-groups =
   [WT957SC7MJ.org.qutty.Qutty]`, plus
   `com.apple.developer.web-browser.public-key-credential` only when the profile
   grants it. Denext merges the microphone's and V8's entitlements over them,
   checks the profile against the app, embeds it as
   `Contents/embedded.provisionprofile` and signs with the hardened runtime.

After packaging, `scripts/verify-macos-signing.sh` fails the release unless the
profile is embedded and `codesign -d --entitlements :-` shows
`keychain-access-groups`.

## New capabilities (the web browser passkey entitlement)

Adding a capability to the App ID makes its profiles INVALID, and the next run
makes a new profile that grants it; the entitlement is then signed in with no
code change. If a profile still looks good but lacks a new capability, run the
signing check (below) with "regenerate profile" ticked.

## Checking the chain without a release

Actions → **Release** → Run workflow with "signing check" ticked. It runs the
same setup, a full `deno task desktop:package` (signed, notarized, stapled) and
the release's checks, and publishes nothing.

## The API key's role

Managing profiles needs an App Store Connect API key with the Admin role (or App
Manager with access to Certificates, Identifiers & Profiles). With a weaker role
the script stops with a 403 message and exit code 3.
