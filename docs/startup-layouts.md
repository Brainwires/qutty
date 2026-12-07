# Startup and saved layouts

Settings → General → Startup decides what Qutty opens when it starts:

- **Restore last session** (the default): the windows open at the last quit come
  back, each with its tiles, like a browser restoring its tabs.
- **Open a saved layout**: one window with the layout you pick.
- **One empty window**: one window with a new shell.

## What "Restore last session" brings back

| Tile           | After a quit and relaunch                                                                                                                                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Web            | Its last page (its URL; not the scroll position).                                                                                                                                                                                                                                       |
| Terminal       | Kept shells ("Keep shells running after quitting") reattach as before. Otherwise a new shell starts in the folder it was in.                                                                                                                                                            |
| `+` program    | A terminal that ran a program from the `+` menu (Claude Code in a Terminal tile, say) comes back as a shell in its folder; with **Restart programs from the + menu** on, the program runs again. Other commands (logins, `ollama pull`, a program given arguments) are never run again. |
| SSH            | Comes back disconnected, with its Reconnect button (no connection is made on its own).                                                                                                                                                                                                  |
| Coding         | Resumes its agent session under its transcript when Settings → Tiles → "Resume agents after restart" is on; otherwise a new session in the same folder.                                                                                                                                 |
| Source Control | Its repository.                                                                                                                                                                                                                                                                         |

The layout (tiled pattern or free-form rects), the tile order, the focus and the
window's maximized state come back too. Window frames come back from Denext's
`windows.json`; whether the window was maximized is kept by Qutty and given back
with Denext's maximize.

How: the app process writes every workspace's last snapshot to `session.json` in
the app-support folder as the pages save (debounced) and once more when a quit
goes ahead. At the next launch, Qutty reopens the windows Denext recorded
(`windows.lastSession()`; Denext's own `restoreWindows` is off so that the other
two choices can skip it) and hands each page its snapshot, made ready for the
new launch (`relaunchSnapshot` in `lib/workspace/session.ts`). Shells kept in
the PTY daemon win over the record.

## Saved layouts

**Window → Save Layout…** names the window you are in and saves:

- the window: maximized, or its size;
- where each tile is, as shares of the workspace area;
- what each tile starts: a web tile's URL (without any user name or password); a
  terminal's shell, folder and `+` program (its name, never its arguments); a
  Coding tile's backend, folder and preset name; a Source Control tile's
  repository.

Never saved: terminal contents, agent sessions, sign-ins, SSH tiles. Saving
under a name you already used replaces that layout.

**Window → Open Layout: <name>** opens it in a new window (in the browser demo,
in the window you are in). Settings → Startup lists the layouts: rename, delete,
or use one at startup. They live in `layouts.json` in the app-support folder,
sanitized on every read and write (`lib/workspace/startup.ts`,
`lib/workspace/arrangement.ts`).

### Geometry

A layout opens in the free-form view with each tile at its share of the area
(`fracs` in `lib/workspace/freeform.ts`), so a 70 / 30 split stays 70 / 30 as
the window changes size (and when it maximizes after the page loads). Move or
resize a tile and it keeps its own rect from then on; the others keep their
shares. The tiled patterns are unchanged: they size tiles by recency and have no
user splits.

### Code + browse + terminal

The built-in layout: a maximized window, a web tile top-left (your home page,
Settings → Links), a terminal top-right, the top row 70% of the height, and a
Claude Code Coding tile across the bottom 30%. Its Coding tile opens in the
folder your last Coding tile used; the first time, it asks.

## Maximized, not full screen

Qutty asks Denext to maximize the window (`maximizeWindow` from
`denext/desktop/window`): macOS zooms it to the screen's visible frame (the menu
bar and Dock stay), Windows and Linux maximize it. Where the runtime cannot (no
maximize, or a window manager that ignores it), the window is set to the
screen's work area (`getWindowState().screen.workArea`).
