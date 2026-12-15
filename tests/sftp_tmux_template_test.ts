// Unit tests for SFTP file manager operations (lib/ssh-command.ts), tmux Control Mode
// (`tmux -CC`, lib/tmux-control.ts), and `.qutty.json` project workspace templates
// (lib/workspace/project-template.ts).

import { assert, assertEquals, assertThrows } from "@std/assert";
import { sftpFileOpBatch } from "../lib/ssh-command.ts";
import {
  parseTmuxControlLine,
  tmuxControlCommand,
  TmuxControlSession,
  tmuxSendKeysHex,
  tmuxSplitCommand,
  unescapeTmuxOutput,
} from "../lib/tmux-control.ts";
import {
  buildProjectTemplate,
  parseProjectTemplate,
  serializeProjectTemplate,
} from "../lib/workspace/project-template.ts";
import type { TerminalEntry } from "../lib/workspace/store.ts";

Deno.test("sftpFileOpBatch: builds safe quoted SFTP batches and validates octal chmod", () => {
  assertEquals(
    sftpFileOpBatch({ op: "mkdir", path: "/srv/my folder" }),
    'mkdir "/srv/my folder"\nbye\n',
  );
  assertEquals(
    sftpFileOpBatch({ op: "rename", path: "/srv/a.txt", to: "/srv/b.txt" }),
    'rename "/srv/a.txt" "/srv/b.txt"\nbye\n',
  );
  assertEquals(
    sftpFileOpBatch({ op: "remove", path: "/srv/old.txt" }),
    'rm "/srv/old.txt"\nbye\n',
  );
  assertEquals(
    sftpFileOpBatch({ op: "remove", path: "/srv/empty", isDir: true }),
    'rmdir "/srv/empty"\nbye\n',
  );
  assertEquals(
    sftpFileOpBatch({ op: "chmod", path: "/srv/run.sh", mode: "755" }),
    'chmod 755 "/srv/run.sh"\nbye\n',
  );
  assertThrows(() =>
    sftpFileOpBatch({ op: "chmod", path: "/srv/run.sh", mode: "999" })
  );
});

Deno.test("tmux-control: unescapes octal %output, tracks windows/responses, builds commands", () => {
  assertEquals(
    unescapeTmuxOutput("hello\\015\\012world\\\\!"),
    "hello\r\nworld\\!",
  );

  const outputs: [string, string][] = [];
  const sess = new TmuxControlSession({
    onOutput: (paneId, text) => outputs.push([paneId, text]),
  });

  sess.feed(
    [
      "%session-changed $1 dev",
      "%window-add @1",
      "%window-renamed @1 editor",
      "%layout-change @1 bb62,80x24,0,0,1",
      "%begin 1700 42 1",
      "pane-0",
      "pane-1",
      "%end 1700 42 1",
      "%output %1 hi\\012",
      "%window-close @1",
      "%exit detached",
      "",
    ].join("\n"),
  );

  assertEquals(sess.sessionId, "$1");
  assertEquals(sess.sessionName, "dev");
  assertEquals(sess.windows.size, 0);
  assertEquals(sess.responses, [{
    commandNumber: 42,
    ok: true,
    lines: ["pane-0", "pane-1"],
  }]);
  assertEquals(outputs, [["%1", "hi\n"]]);
  assertEquals(sess.exited, true);
  assertEquals(sess.exitReason, "detached");

  assertEquals(tmuxControlCommand("dev-1"), "tmux -CC new-session -A -s dev-1");
  assertEquals(tmuxControlCommand(), "tmux -CC new-session -A");
  assertEquals(tmuxSendKeysHex("%1", "ls\n"), "send-keys -t %1 -H 6c 73 0a\n");
  assertEquals(tmuxSplitCommand("%1", "horizontal"), "split-window -h -t %1\n");
  assertEquals(tmuxSplitCommand("%1", "vertical"), "split-window -v -t %1\n");
  assertEquals(parseTmuxControlLine("plain line"), {
    kind: "data",
    line: "plain line",
  });
});

Deno.test("project-template (.qutty.json): parses, sanitizes, and round-trips workspace tiles", () => {
  const raw = JSON.stringify({
    name: "Qutty Dev",
    layout: "master-stack",
    tiles: [
      { kind: "terminal", title: "Server", command: "deno task dev" },
      { kind: "agent", agent: "claude", model: "opus" },
      { kind: "editor", path: "README.md", mode: "markdown-preview" },
      { kind: "web", url: "https://localhost:3000" },
      { kind: "web", url: "javascript:alert(1)" }, // rejected
      { kind: "scm" },
      { kind: "fleet", repo: "Brainwires/qutty" },
    ],
  });
  const parsed = parseProjectTemplate(raw);
  assert(parsed.ok);
  assertEquals(parsed.template.name, "Qutty Dev");
  assertEquals(parsed.template.layout, "master-stack");
  assertEquals(parsed.template.tiles.length, 6);

  const exported = buildProjectTemplate(
    [
      { id: "t1", title: "zsh" } as TerminalEntry,
      {
        id: "t2",
        title: "Docs",
        web: { url: "https://qutty.org" },
      } as TerminalEntry,
      {
        id: "t3",
        title: "Claude Code",
        chat: { cwd: "/repo", agent: "claude" },
      } as TerminalEntry,
    ],
    "cascade",
    "Snapshot",
  );
  const json = serializeProjectTemplate(exported);
  const reparsed = parseProjectTemplate(json);
  assert(reparsed.ok);
  assertEquals(reparsed.template.tiles.length, 3);
});
