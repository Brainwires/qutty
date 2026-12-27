# Future Idea: Companion as a Standalone OS-Wide AI Computer-Control Harness

_Brainstorming notes captured 2026-12-27 on evolving Qutty's Companion into a
standalone desktop AI control harness that can operate both inside any running
Qutty instance and across the entire host machine with high reliability and
minimal token cost._

---

## Vision

Promote **Companion** into its own standalone desktop application (own window,
floating HUD, menu-bar / tray presence, and global wake-word / hotkey entry)
while keeping deep, first-class integration with Qutty:

- **Total control of any Qutty instance:** Companion connects over Qutty's local
  per-user Tile API / IPC socket and can perform anything a human can inside
  Qutty (terminals, coding agents, web tiles via CDP/DOM, built-in editors, SCM,
  DB explorer, Docker, test runner, debugger, spaces, layouts) with zero OCR or
  pixel guessing.
- **Total control of the host OS:** Companion can navigate, inspect, and drive
  any native desktop application, browser, file system, or system tool across
  macOS, Windows, and Linux.
- **Two explicit privilege levels:** **User** (unprivileged default) and **Admin
  / Root** (just-in-time, time-boxed elevation).

---

## Core Architecture: The Tiered Control Ladder

Most existing "computer use" harnesses default to full-screen screenshot +
`(x, y)` click loops. That approach is slow, fragile across DPI/layout changes,
and burns thousands of vision tokens per action.

Companion should always use the cheapest, most deterministic perception and
actuation layer that can accomplish the step, escalating only when needed:

| Tier                                    | Perception & Actuation                                                                                                                                     | Typical Token Cost        | Reliability | Use Cases                                                                           |
| --------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ----------- | ----------------------------------------------------------------------------------- |
| **Tier 0: Structured App APIs**         | Qutty Tile API / IPC, WebView CDP & DOM, CLI tools (`git`, `gh`, `brew`, etc.), AppleScript/JXA, DBus/MPRIS, Windows COM/PowerShell, MCP servers           | ~50 tokens                | ~100%       | Everything inside Qutty, dev workflows, system queries, scriptable apps             |
| **Tier 1: OS Accessibility Tree Diffs** | Native `AXUIElement` (macOS), `UIAutomation` (Windows), `AT-SPI2` (Linux) with short semantic refs (`@btn_3`, `@input_1`) and **turn-to-turn state diffs** | ~150-300 tokens           | High        | Native desktop apps, menus, dialogs, forms, window management                       |
| **Tier 2: Targeted Vision + Local OCR** | Cropped window/region screenshots (never full 5K desktop PNGs every turn) + local OCR fallback                                                             | Higher (only when needed) | Medium      | Canvas apps without accessibility trees (Figma, games, custom Electron/WebGL views) |

---

## Breaking Ground on Token Efficiency & Reliability

1. **Semantic UI State Diffing:** Maintain a live desktop state graph (focused
   app, window stack, accessibility tree hash) and send only compact delta
   patches to the model between steps instead of re-sending full desktop state.
2. **Macro / Skill Crystallization:** The first time Companion solves a
   recurring multi-step GUI/CLI workflow, compile the verified sequence into a
   deterministic local TypeScript/Deno skill using semantic selectors and CLI
   calls. Subsequent runs execute in one tool call with near-zero reasoning
   tokens, falling back to the LLM only when a post-condition fails.
3. **Harness-Side Verification:** Allow the planner to emit short multi-step
   batches with explicit post-conditions (e.g.,
   `expect: { windowTitleContains: "Export" }`, `exitCode: 0`, or
   `axContains: "Saved"`). The harness verifies locally without burning an LLM
   round-trip on every click.
4. **Local Perception + Frontier Planning Split:** Run a fast local model (or
   deterministic native parser) to summarize noisy accessibility trees, DOM
   snapshots, and terminal logs into concise state before invoking a frontier
   model for planning or recovery.

---

## Security Model: Deno Sandboxing, User vs. Admin, and Prompt-Injection Guardrails

### Where Deno Security Applies (and Its Honest Limits)

- **Inside the Deno sandbox:** Community skills, MCP tool scripts, and
  LLM-generated helper scripts run under strict per-skill Deno permissions
  (scoped `--allow-read`, `--allow-net=<host>`, scratch-only writes, no FFI, no
  `--allow-run`). This prevents untrusted or buggy scripts from silently reading
  `~/.ssh`, Keychain, or arbitrary files.
- **At the OS-control boundary:** Once Companion itself can synthesize OS
  keyboard/mouse input or run an interactive user shell, Deno's process-level
  sandbox is no longer the security boundary (an agent that can type into a
  terminal can invoke anything the user can). Safety at this level must be
  enforced deterministically by the **harness and OS**, not by prompts alone.

### Two Control Levels

- **User Mode (Default):**
  - Runs strictly unprivileged as the current user.
  - Enforces deterministic harness rules: move-to-trash instead of permanent
    `rm -rf`, automatic workspace/git checkpoints before bulk edits, loop and
    blast-radius circuit breakers, and explicit 1-tap confirmations for
    protected sinks (Keychain, password managers, `~/.ssh`, banking/auth
    origins).
- **Admin / Root Mode:**
  - Never expose an always-on root daemon directly to an LLM.
  - Use **just-in-time, time-boxed privilege elevation** (Touch ID /
    `SMAppService` helper on macOS, `pkexec` on Linux, UAC elevation broker on
    Windows) scoped to a specific task or short lease (e.g., 5 minutes), backed
    by an append-only local audit log.

### Mandatory Operational Safeguards

- **Instant Hardware Kill Switch:** A global hotkey (e.g., `Cmd+Shift+Escape`)
  plus a "human grabbed the mouse" detector immediately halts all input
  synthesis and returns full control in <50 ms.
- **Indirect Prompt-Injection Taint Tracking:** Even when users trust the
  underlying model, untrusted external inputs (web pages, emails, chat messages,
  third-party repo files) can contain prompt injections. Whenever a turn ingests
  tainted external content, the harness automatically blocks Admin elevation and
  sensitive sinks (shell execution, credential access, outbound messaging)
  unless the user confirms with a 1-tap approval.

---

## Leverage from Existing Brainwires / Qutty Infrastructure

Companion already has a large portion of the underlying foundation in place:

- **Denext + Laufey:** Cross-platform native desktop runtime, floating HUD /
  child windows, global shortcuts, tray/menu-bar lifecycle, native OS dialogs
  and notifications.
- **Qutty Tile API & Agent Hub:** Direct structured control of every terminal,
  web tile, editor, and coding agent inside Qutty.
- **On-Device Voice Stack:** Local `rullama-audio-ffi` + Whisper STT + wake-word
  daemon + TTS for hands-free voice control.
- **Local + Cloud Inference & Qutty Remote:** Offline-capable local routing via
  Ollama/`rullama` plus E2EE remote control from mobile or other machines.
