# VNC & Windows Remote Desktop (RDP)

Qutty includes built-in **VNC** and **Windows Remote Desktop (RDP)** connection
managers alongside its built-in [RTCI Access](reachmydevice.md) (formerly
ReachMyDevice) client and SSH manager.

---

## Opening the Connection Managers

- **Launch menu (`+ ▾`):** choose **VNC & Windows RDP…**
- **Command Palette (`Cmd+Shift+P` / `Ctrl+Shift+P`):**
  - **VNC Connections Manager…**
  - **Windows Remote Desktop (RDP) Manager…**

Saved connections are stored in Qutty's app-support folder
(`remote-connections.json`). Optional passwords are stored **exclusively in your
OS credential store** (macOS Keychain, Windows Credential Manager, or Linux
Secret Service) and are never written in plaintext to connection files or `.rdp`
exports.

---

## VNC (All RFB Servers)

Qutty ships a **built-in RFB 3.3 / 3.7 / 3.8 viewer tile** that renders remote
desktops directly inside Qutty's tiling workspace alongside your terminals and
web tiles.

- **Works with any standard VNC / RFB server:** TigerVNC, TightVNC, RealVNC
  (Standard VNC Auth / None), Apple Screen Sharing, `x11vnc`, WayVNC, QEMU/KVM,
  Docker VNC containers, and `websockify` / noVNC (`ws://` or `wss://`).
- **Quick Connect:** enter `host`, `host:5901`, `host:1` (display offset
  `5900 + N`), `host::5901`, or a `ws://` / `wss://` websockify URL.
- **Interactive controls:** pointer & wheel forwarding, X11 keysym keyboard
  forwarding, **View only** toggle, **Ctrl+Alt+Del**, bidirectional clipboard,
  and live desktop resize (`DesktopSize`).
- **System Viewer fallback:** click **System** (in the manager) or **System
  Viewer** (in the tile toolbar) to open `vnc://host:port` in macOS Screen
  Sharing or your OS's native VNC client when a host requires proprietary auth
  (such as Apple ARD or RealVNC Cloud/RSA-AES).

---

## Windows Remote Desktop (RDP)

The **Windows RDP** tab manages saved Windows Remote Desktop connections with
full `.rdp` interoperability:

- **Connection settings:** host, port (`3389`), username, domain, resolution or
  fullscreen, clipboard sharing, drive redirection, RD Gateway, certificate
  verification (`TOFU` or ignore), and Keychain-backed passwords.
- **`.rdp` import & export:** import existing Microsoft `.rdp` files with
  **Import .rdp…**, or export any saved entry as a standard `.rdp` file
  (passwords are never embedded in exported `.rdp` files).
- **Native cross-platform launch:**
  - **Windows:** opens directly in built-in `mstsc.exe`.
  - **macOS:** launches **Windows App** (formerly Microsoft Remote Desktop) if
    installed, or **FreeRDP** (`xfreerdp3` / `xfreerdp` / `sdl-freerdp`).
  - **Linux:** launches **FreeRDP** (`xfreerdp3` / `xfreerdp` / `wlfreerdp` /
    `sdl-freerdp`) or **Remmina**.

---

## Want End-to-End Encrypted NAT Traversal Without Opening Ports?

See [RTCI Access (Built-in Remote Desktop)](reachmydevice.md) — Qutty's built-in
RTCI Access (formerly ReachMyDevice) client works over WebRTC with `reachmy.dev`
or a self-hosted rendezvous + TURN server
([github.com/Brainwires/reachmydevice](https://github.com/Brainwires/reachmydevice)).
