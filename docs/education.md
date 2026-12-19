# Qutty for Computer Science Courses & University Labs

Qutty is a free, open-source, **100% local-first** developer workbench (zero
accounts, zero cloud telemetry — FERPA-friendly out of the box) that replaces 6+
fragmented tools in a single install across macOS, Linux, and Windows:

- **Terminal** (Ghostty-compatible protocols, zero-config zsh/bash/fish
  integration, Docker Linux Sandbox)
- **Jupyter Notebook / Lab / Remote GPU (SSH)** (native `.ipynb` runner, managed
  JupyterLab Web Tile, 1-click SSH GPU tunnels, clean `.ipynb` Git cell diffs)
- **Code, Markdown & Hex Editor** (with LSP diagnostics & Find All References)
- **Source Control (Git)** (visual staging, side-by-side diffs, PR review, clean
  `.ipynb` cell diffing)
- **Database Explorer** (SQLite, PostgreSQL, MySQL — replaces TablePlus /
  DBeaver)
- **API Client** (REST, GraphQL, cURL/Postman/OpenAPI import — replaces Postman)
- **SSH, VNC, RDP & RTCI Access** (connect to university compute nodes and lab
  machines)

## One-Click Course Starter Packs

From Qutty's **Start Hub** (or via a repo's `.qutty.json` template), students
launch an entire multi-tile lab workspace in one click:

| Starter Pack                     | Included Tiles                                                   | Replaces                                           |
| -------------------------------- | ---------------------------------------------------------------- | -------------------------------------------------- |
| **CS 101 / Systems & OS**        | Shell + Code Editor + Source Control + Test Runner               | VS Code + Terminal + Git GUI                       |
| **Databases & Web Dev**          | SQLite/Postgres Explorer + API Client + Code Editor + Terminal   | Postman + TablePlus + VS Code + Terminal           |
| **Data Science & ML (Jupyter)**  | Jupyter Notebook/Lab + Python Terminal + Database Explorer + Git | Anaconda Navigator + Browser Tabs + Terminal + Git |
| **Distributed / Remote GPU Lab** | Remote SSH JupyterLab + Containers & Ports + Cluster Shell + Git | Manual `ssh -L` + Docker UI + Browser + Terminal   |

### Drop a `.qutty.json` into Your GitHub Classroom Starter Repo

Click **Copy `.qutty.json`** on any Starter Pack in Start Hub and commit it to
the root of your assignment repository. Students simply open the repo in Qutty
and run **Command Palette → Load `.qutty.json` Project Template**.

## Real Jupyter Ecosystem Integration

Qutty integrates directly with standard Jupyter tooling rather than inventing a
proprietary format:

1. **Native `.ipynb` Notebook Tile**: Opens standard `nbformat` v4 notebooks
   directly, discovers installed kernels via `jupyter kernelspec list --json`,
   executes cells live (`Shift+Enter`), strips outputs for clean Git commits
   (**Strip Outputs**), and exports runnable `.py` / `.ts` scripts.
2. **Managed Local JupyterLab & University JupyterHub**: Discovers running
   servers via `jupyter server list --jsonlist`, launches
   `jupyter lab --no-browser` (or `uv tool run jupyterlab`) on click, and opens
   the authenticated URL in a tiled Qutty native WebView right next to the
   terminal.
3. **One-Click Remote GPU Cluster (SSH Tunnel)**: Builds and launches
   `ssh -t -L <localPort>:127.0.0.1:<remotePort> <host> "jupyter lab --no-browser ..."`
   so students never fight manual port-forwarding flags.
4. **Clean `.ipynb` Git Diffs**: Qutty's Source Control tile automatically
   switches `.ipynb` diffs into **Notebook Cells** mode, filtering noisy
   `execution_count` and base64 image churn so TAs and professors can review
   notebook commits cleanly.
