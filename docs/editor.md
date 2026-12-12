# Built-in VS Code-Style Editors

Qutty includes a zero-dependency, built-in VS Code-style **Editor tile** so you
can inspect and edit code, Markdown documents, and raw binary files directly
alongside your terminals, coding agents, web tiles, and Source Control — moving
Qutty one step closer to a full IDE for
[Denext](https://github.com/Brainwires/denext).

## Opening the Editor

- Click **`+ ▾ → Editor (Code / Markdown / Hex)`** in the switcher bar.
- Open from the **Command Palette**:
  - `Editor: Open Built-in Code / Text Editor`
  - `Editor: Open Markdown Preview`
  - `Editor: Open Markdown WYSIWYG Editor`
  - `Editor: Open Hex Viewer / Editor`
- Click the **`✎` (Edit in Qutty)** button on any file row or diff view inside a
  **Source Control** tile.

## Four Seamless Modes

Switch between modes at any time from the editor toolbar:

1. **Code / Text Editor:** Monospace editing with line-number gutter, language
   detection, 2-space Tab indentation, **Find & Replace** (`Cmd/Ctrl+F`), and
   atomic file saves (`Cmd/Ctrl+S`).
2. **Markdown Preview:** Side-by-side split view pairing live GitHub-Flavored
   Markdown editing with an XSS-safe rendered preview.
3. **Markdown WYSIWYG Editor:** Visual rich-text editing with a formatting
   toolbar (`H1`, `H2`, **Bold**, _Italic_, List, Quote, HR) that
   bidirectionally syncs cleanly to GitHub-Flavored Markdown on save.
4. **Hex View / Editor:** 16-byte-per-row offset, hexadecimal, and ASCII
   inspector with inline byte editing (`00`–`FF`), 4 KB pagination for larger
   files, and live hex byte-sequence or ASCII search.

## File Explorer Sidebar

Toggle the **Files** sidebar in any Editor tile to browse directories, step up
parent folders, and open files without leaving your workspace. All writes are
performed atomically (temp-file + rename) with no extra Deno permissions.

## Default Document Opener & OS File Associations

Right beside **Default browser** in **Settings → Links & web → Document
associations** (or via Command Palette:
`Settings: Default Document Opener & File Associations`), you can register Qutty
as the OS default opener for all or any combination of its supported format
groups:

- **Plain text & logs:** `.txt`, `.log`, `.cfg`, `.ini`, `.conf`, `.env`,
  `.properties`
- **Markdown:** `.md`, `.markdown`, `.mdx` (opens directly in Markdown Preview
  with instant switch to Code or WYSIWYG)
- **Source code & config:** `.ts`, `.tsx`, `.js`, `.jsx`, `.json`, `.jsonc`,
  `.yaml`, `.yml`, `.toml`, `.rs`, `.py`, `.go`, `.c`, `.h`, `.cpp`, `.java`,
  `.kt`, `.swift`, `.rb`, `.php`, `.sh`, `.css`, `.scss`, `.sql`, `.xml`,
  `.graphql`, `.vue`, `.svelte`, `.lua`, `.zig`, `.gleam`, and more
- **HTML & web documents:** `.html`, `.htm`, `.xhtml`, `.svg`
- **CSV, data & binary / hex:** `.csv`, `.tsv`, `.bin`, `.wasm`, `.dat` (binary
  files open automatically in Hex Editor mode)

Platform integration:

- **macOS:** Packaged `Qutty.app` declares all supported UTIs and extensions in
  `Contents/Info.plist` (`CFBundleDocumentTypes`), and Settings uses
  CoreServices LaunchServices APIs (`LSCopyDefaultRoleHandlerForContentType` /
  `LSSetDefaultRoleHandlerForContentType`) to inspect and set default handlers
  immediately.
- **Linux:** Packaged `.desktop` entries advertise all supported MIME types, and
  Settings queries/sets defaults via `xdg-mime`.
- **Windows:** Settings registers Qutty's per-user `Qutty.Document` ProgID,
  `OpenWithProgids`, and `RegisteredApplications` (no admin rights required) and
  opens Windows Settings → Default apps to confirm.

Files double-clicked in Finder / Explorer / your file manager, dragged onto the
Qutty icon, or passed on the command line open directly in a Built-in Editor
tile in your active workspace window with its File Explorer rooted at the file's
folder.
