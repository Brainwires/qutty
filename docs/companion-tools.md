# The companion's tools

The companion acts on the window through the agent hub's MCP tools
(`lib/hub/tools.ts`). Every tool it can call has a switch in **Settings →
Companion → Tools**, grouped as Terminals, Web, Coding tiles, and Hub and
messaging, each with a line saying what it allows. **Turn all on** turns every
switch on; **Defaults** goes back to the shipped defaults below.

## Enforcement

The hub enforces the switches, in its MCP handler (`createHubHandler`, option
`companionTools`), which every companion call goes through: the companion's
socket (the Claude Code brain) and the in-process brains (Ollama, the API key
brain) alike.

- A tool that is off is not in the companion's `tools/list`.
- A call to it anyway is refused ("turned off: the user disabled it in Settings
  → Companion → Tools") and written to the audit log (`companion-audit.jsonl`,
  Settings → Companion → Activity) with `ok: false`.
- A brain reads `tools/list` once, when it starts, so the hub restarts the
  brain's session when the set of tools that are on changes.
- The companion's system prompt says that a missing or refused tool was disabled
  by the user.

The tile tools every agent gets (`whoami`, `list_peers`, `set_name`,
`set_status`, `send_message`, `read_messages`, `wait_for_message`,
`read_screen`, `read_scrollback`, `read_page`, `ask_user`) have switches too,
but only for the companion's own use. **Tile agents always keep them.** The
switches never change what a tile may call (`canCall` in `lib/hub/protocol.ts`
is unchanged).

## Defaults

| Off on a new install | Why                                            |
| -------------------- | ---------------------------------------------- |
| `answer_permission`  | answers a Coding tile's permission questions   |
| `web_eval`           | runs arbitrary JavaScript in a page            |
| `web_crawl`          | downloads up to 200 pages                      |
| `close_tile`         | ends whatever runs in a tile                   |
| `set_agent`          | can switch a Coding tile to Bypass permissions |
| `interrupt_agent`    | stops an agent mid-turn                        |
| `web_type`           | fills in and submits forms                     |

Everything else is on. `write_tile` stays on although it is invasive: "restart
the dev server" and voice commands routed to the companion ("run the tests in
tile 2") type into a terminal with it, and those are core companion features.

**Upgrading:** settings saved before this release had no tool switches. They
keep every tool that existed then **on**, so nobody silently loses a tool they
used. The tools added in this release start at their defaults (`read_chat`,
`prompt_agent` and `web_fetch` on; `answer_permission`, `interrupt_agent`,
`set_agent` and `web_crawl` off).

## Coding tiles

A Coding tile runs Claude Code, Codex, Antigravity, Ollama or the API headless
behind Qutty's own chat view ([coding-tiles.md](coding-tiles.md)). The companion
drives it through its session (`lib/hub/agent-tools.ts`), not its text mirror.

- `read_chat(tile, before?, limit?)`: the conversation as structured messages,
  oldest first: `user`, `assistant`, `thinking` (summarized: its length and
  first 160 characters), `tool_call` (name and arguments, cut at 2,000
  characters), `tool_result` (status and output, cut at 2,000),
  `permission_request` (`request_id`, tool, arguments, state: pending / allowed
  / allowed_always / denied / withdrawn), `notice`, `error`, and `turn_end`
  (outcome, duration, output tokens, cost). Also the tile's status (idle / busy
  / waiting), agent, model and permission mode. Pages back with `before`: the
  `before` the previous page returned.
- `prompt_agent(tile, text, attachments?)`: a message as if the user typed it.
  Returns `started`, or the message's position in the tile's queue while a turn
  runs.
- `interrupt_agent(tile)`: the tile's Stop.
- `answer_permission(tile, request_id, decision, note?)`: `allow`,
  `allow_always` or `deny`. Its mode is set under the tool's switch:
  - **Ask me first** (the default): the companion's bubble shows "Cutie wants to
    Allow Bash `rm -rf build` in api-server" with Allow / Deny. The user's click
    decides and the tool returns the user's decision. A dismissed bubble decides
    nothing: the request stays open in the tile.
  - **Decide on its own**: the decision is applied directly.
- `set_agent(tile, model?, mode?)`: the header's model and permission mode
  dropdowns.
- `spawn_tile(kind: "coding", agent?, folder, preset?, model?)`: a Coding tile,
  opened as + ▾ → Coding opens one, without the folder question.
  `kind: "web", url` opens a web tile.

## Background web tools

`web_fetch` and `web_crawl` fetch pages from the hub itself (Deno's `fetch`),
with no tile (`lib/hub/fetch-tools.ts`; the page is read without a browser by
`lib/web/extract.ts`).

- Every request says it is Qutty
  (`User-Agent: … Qutty/1.0; companion web_fetch …`) and sends no cookies
  (`credentials: "omit"`). A web tile's session is not used: the tiles' cookies
  live in the window's web views, out of the hub's reach. For a page that needs
  the user's login, the companion uses a web tile.
- A page is capped at 5 MB and 20 seconds. Only http and https are fetched.
- `web_fetch(url, selector?, maxChars?, format?)`: the page's title and main
  content (its `<article>` or `<main>`, else the body without navigation,
  headers, footers, asides and forms) as markdown (default), text or html.
  `maxChars` defaults to 20,000 (at most 200,000). `selector` is a simple CSS
  selector: tag, `#id`, `.class`, `[attr=value]` and descendants.
- `web_crawl(url, maxPages?, maxDepth?, sameOrigin?, include?, exclude?, rate?, perPageChars?)`:
  breadth first from `url`. `maxPages` defaults to 20 (at most 200), `maxDepth`
  to 2 (at most 5), `sameOrigin` to true, `rate` to 1 request a second (0.05 to
  5), the site's `Crawl-delay` when it asks for longer (at most 30 s). Each
  page's text is cut at `perPageChars` (default 2,000, at most 20,000) and all
  the pages' text at 150,000 characters; `web_fetch` reads one page whole. A
  crawl also stops at 50 MB or 10 minutes. Cancelling the call (interrupting the
  companion) stops it, and it returns the pages it read.
- robots.txt is honoured by default (RFC 9309: the `Qutty` group, else `*`; a
  4xx means no rules, a 5xx or no answer means nothing is allowed). The
  **Respect robots.txt** switch under `web_crawl` turns that off.
