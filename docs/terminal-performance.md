# Terminal Renderer Performance & `libghostty-vt` Evaluation

This document evaluates Qutty's terminal rendering pipeline and compares
embedding **`libghostty-vt`** against optimizing **xterm.js + WebGL** inside
Qutty's Denext desktop architecture.

## Current Pipeline (xterm.js + WebGL + Adaptive Write Batching)

Qutty runs inside a native OS WebView (`WKWebView` on macOS, `WebKitGTK` on
Linux, `WebView2` on Windows) hosted by Denext:

1. **PTY Host (`desktop/pty.ts` / `qutty-ptyd`):** Reads raw bytes from
   `Deno.openPty`, maintains a bounded 512 KB replay ring, and streams UTF-8
   chunks over Denext's desktop event channel.
2. **Protocol Pipeline (`lib/terminal-manager.ts`):**
   - `SyncOutputBuffer` buffers DEC mode 2026 (`CSI ? 2026 h/l`) synchronized
     frames atomically so full-screen TUIs (Neovim, Claude Code, Codex, `htop`)
     never tear mid-frame.
   - `KittyGraphicsState` processes `APC G` inline image placements.
   - **`AdaptiveWriteBatcher` (`lib/terminal-batcher.ts`)** passes small
     interactive chunks (`<= 512` chars when idle) straight to `term.write()`
     with **0 ms added keystroke latency**, while coalescing high-throughput
     bursts (e.g. `cargo build`, `cat`, test logs) into 16 ms (~60 Hz) / 64 KB
     batches so xterm.js parses and uploads WebGL glyph quads once per frame.
3. **Renderer (`@xterm/xterm` + `@xterm/addon-webgl`):** GPU-accelerated glyph
   atlas rendering with automatic canvas fallback, OSC 7/133 marks, Kitty
   keyboard protocol, and full accessibility tree / screen-reader support.

## Evaluating `libghostty-vt`

| Criterion                         | xterm.js + WebGL + Batching                                                                            | `libghostty-vt` (FFI / WASM)                                                                                                                                                                                  |
| :-------------------------------- | :----------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Interactive echo latency**      | Sub-millisecond fast path (`AdaptiveWriteBatcher`)                                                     | Sub-millisecond                                                                                                                                                                                               |
| **Bulk throughput (`cat 100MB`)** | High (coalesced 64 KB / 16 ms frames; bounded by WebView IPC)                                          | Up to 5x faster VT parsing in native Zig                                                                                                                                                                      |
| **Rendering surface**             | Native WebGL canvas inside WebView (tiles freely with HTML, web tiles, editors, Source Control, skins) | Requires either a custom native Metal/Vulkan/OpenGL sub-layer per tile (breaks CSS skins, free-form overlap, HTML overlays) OR serializing dirty cell grids back to JS/WASM (loses most native Metal speedup) |
| **Web / Browser dev parity**      | 100% identical in desktop & Chromium E2E                                                               | Requires separate WASM build + custom WebGPU/WebGL cell renderer                                                                                                                                              |
| **Bundle & CI complexity**        | Zero native build matrix overhead across macOS/Linux/Windows arm64+x64                                 | Zig cross-compilation + ABI tracking for 5 OS/arch targets                                                                                                                                                    |
| **Ecosystem features**            | Mature links, accessibility, IME, `DefaultKeyBinding.dict`, grapheme clusters, search, selection       | Would need re-implementing DOM selection, IME, screen-reader tree, and link hit-testing                                                                                                                       |

## Decision & Next Milestones

- **Decision (0.8.x):** Keep **xterm.js + WebGL** as Qutty's primary renderer
  and invest in zero-cost pipeline wins:
  1. **Shipped:** DEC mode 2026 synchronized output (`SyncOutputBuffer`) +
     **`AdaptiveWriteBatcher`** (0 ms interactive passthrough + 16 ms / 64 KB
     burst coalescing).
  2. **Next (when needed):** Offload heavy VT parsing to a Web Worker or
     `libghostty-vt` compiled to WASM _only_ if profiling shows JS main-thread
     VT parsing saturates above IPC bandwidth on multi-tile log floods, while
     preserving WebView DOM/CSS tiling, IME, accessibility, and skinning.
