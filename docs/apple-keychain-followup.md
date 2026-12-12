# Apple Review Follow-Up Note — Case `HPNSZQ83U8`

> **Status:** Draft ready to send **only** if Apple asks for follow-up details
> regarding Qutty's web browser entitlement / Keychain / AutoFill credential
> provider review (or if you choose to proactively append it to `HPNSZQ83U8`).

---

## Suggested Follow-Up Message

Hello Apple Review Team,

Thank you for reviewing Qutty (`org.qutty.Qutty`) under case `HPNSZQ83U8`.

Since our initial submission, we have shipped substantial, first-class web
browser capabilities inside Qutty's native `WKWebView`-backed web tiles so that
users who set Qutty as their macOS default browser have a complete, secure,
privacy-respecting browsing experience:

- **Default Browser & Navigation:** Registered as a macOS HTTP/HTTPS web browser
  (`Info.plist` URL & document types), full History manager, Bookmark Manager &
  bookmarks bar, Downloads manager with native notifications, Reader Mode, Find
  in Page, View Source, and per-site zoom persistence.
- **Profiles, Private Windows & Tile Groups:** Isolated persistent browser
  profiles with separate cookies/storage/history/passkeys, ephemeral Private
  Windows (`WKWebsiteDataStore.nonPersistent()`), popup window handling, and
  browser-style named/colored tile groups.
- **Security & Privacy Protections:**
  - Native `WKContentRuleList` content blocking (bundled EasyList/EasyPrivacy
    tracker & ad blocking, never fetched at runtime).
  - **HTTPS-Only mode** upgrading `http://` navigations to `https://` with an
    explicit warning interstitial and per-host allowlist before falling back.
  - **Phishing & malware protection** checking navigations against threat lists
    with a full-page warning interstitial.
  - **Per-site permissions & Site Settings** popover (camera, microphone,
    location, notifications, clipboard, popups, autoplay, zoom, cookies, and
    one-click clear site data).
  - **FedCM account chooser** integration and **passkeys** backed by macOS
    Secure Enclave / platform authenticator.
  - **Saved passwords** stored strictly in macOS Keychain under Qutty's isolated
    service namespace, gated behind OS authentication confirmation before
    autofill or reveal.
- **Automated Verification:** Cross-platform site-compatibility smoke suite
  (including real macOS `WKWebView` autofill, upload, media, ephemeral partition
  isolation, and download checks) runs on every commit in CI.

Please let us know if you need a screencast walkthrough or any additional
technical details about Qutty's credential handling or sandboxing.

Best regards,\
Brainwires / Qutty Team
