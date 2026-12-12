# Fleet Awareness & Built-in Fleet CI Dashboard

Qutty is natively **Fleet-aware**, tying your terminals, coding agents, Source
Control, editors, and CI runner fleet into a single tiling workspace.

## Live Bar Indicator

When [Fleet](https://github.com/Brainwires/fleet) is installed and running on
your machine, Qutty reads Fleet's local cache strictly read-only (zero extra
GitHub API calls) and displays a live **`Fleet running/queued`** status pill in
the switcher bar colored by pool health (`ok`, `warn`, or `alert`). Clicking the
pill opens or focuses the built-in Fleet dashboard tile.

## Interactive Fleet Dashboard Tile

Open a Fleet tile from **`+ ▾ → Fleet CI Dashboard`**, the **Command Palette**
(`Fleet: Open CI & Runner Pool Dashboard`), or by clicking the Fleet bar pill:

- **Overview:** Self-hosted runner pools (slots, busy/running/queued counts,
  health state, reason) and live active/queued CI jobs with direct links into
  Qutty web tiles.
- **Runs:** Recent GitHub Actions runs across your watched repositories with
  repo filtering, **Open in Web Tile**, **Re-run Failed**
  (`gh run rerun
  --failed`), and **Cancel** (`gh run cancel`) — guarded so
  default branches (`main`/`master`) are never cancelled by mistake.
- **Machines:** Live CPU, memory, and disk telemetry from Fleet's
  `machines.json`.
- **Events:** Real-time Fleet event journal (`fleet-events.jsonl`) with a
  **Problems only** filter.
- **Open Fleet App:** One-click button to bring the standalone native Fleet
  window forward when installed.

## Installing Fleet

Fleet is open source at
[github.com/Brainwires/fleet](https://github.com/Brainwires/fleet). Qutty
automatically discovers Fleet's OS data directory on macOS
(`~/Library/Application Support/dev.brainwires.fleet`), Linux
(`$XDG_DATA_HOME/dev.brainwires.fleet` or
`~/.local/share/dev.brainwires.fleet`), and Windows
(`%APPDATA%\dev.brainwires.fleet`).
