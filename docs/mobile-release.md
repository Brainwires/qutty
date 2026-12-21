# Qutty Mobile (iOS & Android) — Build, Signing, Fastlane & OTA Guide

Qutty Mobile wraps Qutty's static SPA (`out/`) in a Capacitor 8 native shell
inside [`mobile/`](../mobile/) using Denext's managed mobile & Fastlane
toolchain (`denext mobile`, `denext fastlane`, `denext ota`).

> **No physical phone runners are required in Fleet.**
>
> - **iOS (`.ipa` → TestFlight / App Store)** builds on **`mac-arm`** (Mac mini
>   M5 Pro, fallback `macos-15`) using Xcode + Fastlane.
> - **Android (`.aab` / `.apk` → Google Play)** builds on **`linux-x64`**
>   (`biscuits`, fallback `ubuntu-24.04`) using JDK 21 + Android SDK + Fastlane.

---

## 1. Local Development

```sh
# Export static SPA, write OTA manifest, and sync iOS/Android Capacitor shells
deno task mobile:sync

# Regenerate all iOS/Android icons (including iOS 18 dark) & splash from icons/source.png
deno task mobile:assets

# Recompute & embed the native-layer SHA-256 fingerprint (OTA safety gate)
deno task mobile:fingerprint

# Run App Store / Play Store readiness & security diagnostics
deno task mobile:doctor
```

Preview the touch-first Mobile Shell in any browser with `?mobile=1`.

---

## 2. Tag-Triggered Releases (`v*`) & Manual Mobile Releases

Pushing any `v*` tag triggers
[`.github/workflows/release.yml`](../.github/workflows/release.yml):

- **Pre-release tags** (e.g. `v1.0.0-beta.3`):
  - iOS runs `fastlane ios beta` → uploads signed `.ipa` to **TestFlight**.
  - Android runs `fastlane android beta` → uploads signed `.aab` to **Google
    Play Internal** and attaches a signed `.apk` to the GitHub Release.
- **Stable tags** (e.g. `v1.0.0`):
  - iOS runs `fastlane ios release` → uploads signed `.ipa` to **App Store
    Connect**.
  - Android runs `fastlane android release` → uploads signed `.aab` to **Google
    Play Production** and attaches a signed `.apk` to the GitHub Release.
- **Graceful fallback when secrets are not configured yet:** Both `mobile_ios`
  and `mobile_android` are best-effort (never blocking desktop macOS/Linux
  releases) and automatically fall back to building unsigned verification
  artifacts so every tag still validates the Xcode and Gradle builds.

For standalone TestFlight/Play uploads or **Over-the-Air (OTA) UI-only updates**
without cutting a full desktop release, trigger
[`.github/workflows/mobile-release.yml`](../.github/workflows/mobile-release.yml)
from GitHub Actions (`workflow_dispatch`).

---

## 3. Repository Secrets Checklist (Settings → Secrets and variables → Actions)

### Apple Developer / App Store Connect (iOS)

| Secret                                | Description                                                                               |
| ------------------------------------- | ----------------------------------------------------------------------------------------- |
| `APPLE_TEAM_ID`                       | 10-character Apple Developer Team ID                                                      |
| `APP_STORE_CONNECT_API_KEY_KEY_ID`    | App Store Connect API Key ID (falls back to `NOTARY_KEY_ID` if it has App Manager access) |
| `APP_STORE_CONNECT_API_KEY_ISSUER_ID` | App Store Connect Issuer UUID (falls back to `NOTARY_ISSUER`)                             |
| `APP_STORE_CONNECT_API_KEY_KEY`       | Raw `.p8` key contents (falls back to `NOTARY_KEY_P8`)                                    |
| `MATCH_GIT_URL`                       | Private git repository URL for `fastlane match` certificates & profiles                   |
| `MATCH_PASSWORD`                      | Encryption passphrase for `fastlane match`                                                |
| `MATCH_GIT_BASIC_AUTHORIZATION`       | Base64 of `user:token` for HTTPS access to `MATCH_GIT_URL`                                |

One-time `match` bootstrap from a Mac signed into your Apple Developer account:

```sh
cd mobile
MATCH_GIT_URL="https://github.com/Brainwires/qutty-ios-certs.git" \
  deno run -A jsr:@denext/denext@^4.32.1/cli fastlane match appstore
```

### Google Play (Android)

| Secret                      | Description                                                                  |
| --------------------------- | ---------------------------------------------------------------------------- |
| `ANDROID_KEYSTORE_BASE64`   | Base64-encoded upload `.jks` keystore (`base64 -i upload.jks \| tr -d '\n'`) |
| `ANDROID_KEY_ALIAS`         | Key alias inside the upload keystore                                         |
| `ANDROID_KEYSTORE_PASSWORD` | Keystore password                                                            |
| `ANDROID_KEY_PASSWORD`      | Private key password                                                         |
| `SUPPLY_JSON_KEY_DATA`      | Raw JSON contents of the Google Play Console service-account key             |

One-time upload keystore generation:

```sh
keytool -genkey -v -keystore upload.jks -keyalg RSA -keysize 2048 -validity 10000 -alias qutty-upload
```

### Denext OTA Signing (Optional, Recommended Before Store Launch)

```sh
# 1. Generate a P-256 signing keypair (NEVER commit ota.key!)
deno run -A jsr:@denext/denext@^4.32.1/cli ota keygen ota.key

# 2. Embed the public key into ios/ and android/ native projects
deno run -A jsr:@denext/denext@^4.32.1/cli mobile add-ota mobile --public-key ota.key.pub

# 3. Store the contents of ota.key in GitHub Secret: DENEXT_OTA_SIGNING_KEY
```

---

## 4. Fleet Self-Hosted Runner Provisioning

- **`mac-arm` (Mac mini M5 Pro / `ci-mac` VM):**
  - The host Mac mini has full `/Applications/Xcode.app` + iOS SDK, while the
    `ci-mac` runner VM currently has CommandLineTools only. Until full Xcode.app
    is installed inside `ci-mac` (#212), `mobile_ios` runs on `macos-15`
    (preinstalled Xcode + iOS SDK); once `ci-mac` has Xcode, switch `mobile_ios`
    back to `pick-runners` (`macos-arm64@macos-15`).
  - Denext installs and caches its pinned Fastlane (`2.240.1`) automatically on
    first run.
- **`biscuits` (`linux-x64`):**
  - Workflows automatically install Temurin JDK 21 + Android Command-Line Tools
    SDK (`platforms;android-36`, `build-tools;36.0.0`) on demand if
    `ANDROID_HOME` is not already cached on the host.
  - To pre-warm the SDK permanently on `biscuits`, install Android command-line
    tools to `/opt/android-sdk` and export `ANDROID_HOME=/opt/android-sdk` in
    the runner environment.
