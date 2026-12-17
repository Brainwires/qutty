# RTCI Access (Built-in Remote Desktop)

Qutty includes a **built-in RTCI Access** (formerly ReachMyDevice) client — no
separate viewer install is required. You can sign in to **`reachmy.dev`** (or
your own self-hosted rendezvous server), open the **`reachmy.dev` web console
internally inside a Qutty web tile**, and connect to remote desktops directly
inside Qutty's tiling workspace alongside your terminals, SSH sessions, and
coding agents.

---

## Opening RTCI Access in Qutty

- **Start Hub:** click **RTCI Access** under **Connection Managers**
- **Launch menu (`+ ▾`):** choose **RTCI Access…**
- **Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`):**
  - **RTCI Access: Sign in & Connect to Device…** — sign in, browse registered
    `rmdd` hosts, rename/remove entries, and launch a built-in viewer tile.
  - **RTCI Access: Open reachmy.dev Console** — opens
    `https://app.reachmy.dev/app/` (or your configured self-hosted rendezvous
    server) internally in a Qutty web tile.

---

## Sign-on at `reachmy.dev` & Internal Console Access

1. **Built-in sign-in:** Enter your `reachmy.dev` username and password inside
   the ReachMyDevice dialog (the Rendezvous server defaults to
   `https://app.reachmy.dev`). Passwords are never persisted; Qutty exchanges
   credentials for an opaque session token held only in memory for the current
   desktop session.
2. **Internal `reachmy.dev` console:** Click **Open reachmy.dev Console in
   Qutty** to open the full `reachmy.dev` web console internally in a Qutty web
   tile. Use the internal console for:
   - Passkey (WebAuthn) sign-in and account registration
   - Managing relay subscriptions / billing (for hosted TURN relay across strict
     NATs)
   - Using the hosted ReachMyDevice web viewer directly inside Qutty
3. **Connecting to a host:** Click **Connect** on any registered `rmdd` device
   to open a built-in **RMD** viewer tile directly in your workspace. The viewer
   connects over WebRTC (H.264 / AV1 video + reliable control data channel) with
   mouse, scroll, USB HID keyboard forwarding, multi-monitor switching,
   view-only mode, and clipboard push.

---

## End-to-End Security

Qutty's built-in client implements ReachMyDevice's full end-to-end verification
model:

- **DTLS-SRTP encryption:** video and control/input data travel directly host ↔
  viewer (or ciphertext-only over TURN). Neither the rendezvous nor the TURN
  server can read screen content or keystrokes.
- **Ed25519 v3 host identity proof:** on every `HelloAck`, Qutty
  cryptographically verifies the host's Ed25519 signature bound to **both**
  endpoints' DTLS certificate fingerprints and checks that the derived
  `device_id` matches the device you selected.
- **TOFU pinning + 6-digit SAS:** host keys are pinned on first use with a
  6-digit Short Authentication String (SAS) shown in the tile toolbar. If a
  host's key ever changes unexpectedly, Qutty refuses the session before sending
  any connection password or input.

---

## Installing `rmdd` on Remote Machines & Self-Hosting a Rendezvous / TURN Server

Qutty ships the **client** built in. To make your own macOS or Linux machines
reachable — or to self-host your own **rendezvous server** and **coturn TURN
server** — visit the open-source ReachMyDevice project:

> **ReachMyDevice project:** https://github.com/Brainwires/reachmydevice

### 1. Install and register the host daemon (`rmdd`)

On each machine you want to reach, install `rmdd` following the
[ReachMyDevice README](https://github.com/Brainwires/reachmydevice#install):

```sh
curl -fsSL https://raw.githubusercontent.com/Brainwires/reachmydevice/main/deploy/release/install.sh | sh
```

Point `rmdd` at `reachmy.dev` (or your own rendezvous server), register the
host's identity key, and enable it as a background service:

```sh
rmdd set rendezvous_url wss://app.reachmy.dev/ws   # or wss://<your-domain>/ws
rmdd register                                      # enrols this host's Ed25519 identity key
rmdd set password <optional-connection-password>   # optional RealVNC-style connection password
rmdd enable                                        # install + start as a background service
```

_(On macOS hosts, grant Screen Recording and Accessibility permissions — see
ReachMyDevice's `docs/macos-permissions.md`. On Linux, `rmdd setup-linux`
configures `uinput` and optional headless display support.)_

### 2. Optionally self-host your own Rendezvous & TURN server

ReachMyDevice is completely self-hostable with no third-party cloud or
subscription required:

1. Deploy `rmd-rendezvous` paired with **coturn** (STUN/TURN for NAT traversal)
   on your own VPS using ReachMyDevice's Docker Compose or Caddy/Cloudflare
   deployment guides (`deploy/docker-compose.yml` and `docs/vps-deployment.md`
   in
   [github.com/Brainwires/reachmydevice](https://github.com/Brainwires/reachmydevice)).
2. Point your `rmdd` hosts at `wss://<your-domain>/ws`.
3. In Qutty's **ReachMyDevice** dialog, set **Rendezvous server** to
   `https://<your-domain>` and click **Use** — both the built-in viewer and the
   **Open Web Console in Qutty** button will automatically talk to your
   self-hosted rendezvous and TURN relay.
