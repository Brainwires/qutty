// SSH on Windows, on every OS: no ControlPath (Win32-OpenSSH has no ControlMaster) and the argv
// without Control options, Windows local paths for scp, the `~/.ssh/config` Include handling
// with a Windows home (lib/ssh-config.ts), and desktop/ssh.ts's SshService in its Windows mode
// (the system OpenSSH program, no forwards, the ssh-agent hint). ssh itself is never started; the
// service's home is a temp folder, never the user's own.

import {
  assert,
  assertEquals,
  assertRejects,
  assertStringIncludes,
  assertThrows,
} from "@std/assert";
import { join } from "@std/path";
import {
  controlArgv,
  controlPathFor,
  scpArgv,
  sftpArgv,
  sshArgv,
} from "../lib/ssh-command.ts";
import {
  ensureInclude,
  hasQuttyInclude,
  loadSshHosts,
  quttyConfPath,
  resolveIncludePath,
  type SshConfigFs,
  userConfigPath,
} from "../lib/ssh-config.ts";
import {
  agentServiceRunning,
  SshService,
  windowsOpenSshPath,
} from "../desktop/ssh.ts";

const WIN_HOME = String.raw`C:\Users\me`;

Deno.test("ssh on Windows: no ControlPath, no Control options, no socket length check", () => {
  assertEquals(controlPathFor(WIN_HOME, "windows"), undefined);
  // A home far longer than a unix socket allows is fine: there is no socket.
  assertEquals(controlPathFor(`C:\\${"x".repeat(200)}`, "windows"), undefined);
  const conn = { controlPath: controlPathFor(WIN_HOME, "windows") };
  assertEquals(sshArgv({ alias: "web" }, conn), [
    "-o",
    "SendEnv=COLORTERM",
    "-o",
    "SendEnv=TERM_PROGRAM",
    "--",
    "web",
  ]);
  assertEquals(
    sshArgv({ host: "h.example", user: "u", port: 2222 }, conn, { tmux: true }),
    [
      "-o",
      "SendEnv=COLORTERM",
      "-o",
      "SendEnv=TERM_PROGRAM",
      "-p",
      "2222",
      "-t",
      "--",
      "u@h.example",
      "tmux",
      "new",
      "-A",
      "-s",
      "qutty",
    ],
  );
  // Transfers and listings still never prompt.
  assertEquals(sftpArgv({ alias: "web" }, conn), [
    "-o",
    "BatchMode=yes",
    "-o",
    "ConnectTimeout=15",
    "-b",
    "-",
    "--",
    "web",
  ]);
  assertThrows(
    () => controlArgv({ alias: "web" }, conn, { op: "check" }),
    Error,
    "no shared connection",
  );
  // The POSIX default is unchanged.
  assertEquals(controlPathFor("/home/u"), "/home/u/.ssh/qutty-%C");
});

Deno.test("ssh on Windows: scp takes drive paths as local operands", () => {
  const conn = { controlPath: undefined };
  assertEquals(
    scpArgv({ alias: "web" }, conn, {
      kind: "upload",
      localPaths: [String.raw`C:\Users\me\a b.txt`, "D:/data/dir"],
      remoteDir: "~/in",
    }),
    [
      "-o",
      "BatchMode=yes",
      "-o",
      "ConnectTimeout=15",
      "-s",
      "-r",
      "--",
      String.raw`C:\Users\me\a b.txt`,
      "D:/data/dir",
      "web:in",
    ],
  );
  assertEquals(
    scpArgv({ alias: "web" }, conn, {
      kind: "download",
      remotePath: "/var/log/x.log",
      localPath: String.raw`C:\Users\me\Downloads\x.log`,
    }).slice(-2),
    ["web:/var/log/x.log", String.raw`C:\Users\me\Downloads\x.log`],
  );
  assertThrows(
    () =>
      scpArgv({ alias: "web" }, conn, {
        kind: "upload",
        localPaths: [String.raw`relative\a.txt`],
        remoteDir: "~",
      }),
    Error,
    "absolute",
  );
});

Deno.test("ssh config on Windows: Include paths with either separator, one spelling", () => {
  for (const home of [WIN_HOME, "C:/Users/me", "C:\\Users\\me\\"]) {
    assertEquals(userConfigPath(home), "C:/Users/me/.ssh/config", home);
    assertEquals(quttyConfPath(home), "C:/Users/me/.ssh/qutty.conf", home);
    assertEquals(
      resolveIncludePath("config.d/*", home),
      "C:/Users/me/.ssh/config.d/*",
    );
    assertEquals(
      resolveIncludePath(String.raw`~\.ssh\work.conf`, home),
      "C:/Users/me/.ssh/work.conf",
    );
    assertEquals(
      resolveIncludePath("~/.ssh/work.conf", home),
      "C:/Users/me/.ssh/work.conf",
    );
    assertEquals(
      resolveIncludePath(String.raw`D:\shared\ssh.conf`, home),
      "D:/shared/ssh.conf",
    );
    assertEquals(resolveIncludePath("~", home), "C:/Users/me");
  }
  // POSIX homes resolve as before.
  assertEquals(resolveIncludePath("x.conf", "/home/u"), "/home/u/.ssh/x.conf");
});

Deno.test("ssh config on Windows: qutty.conf is recognized however it is spelled, never added twice", () => {
  for (
    const line of [
      "Include ~/.ssh/qutty.conf",
      String.raw`Include ~\.ssh\qutty.conf`,
      "Include qutty.conf",
      String.raw`Include C:\Users\me\.ssh\qutty.conf`,
      "Include c:/users/ME/.ssh/QUTTY.conf",
      "Include *.conf",
    ]
  ) {
    const text = `${line}\nHost web\n`;
    assert(hasQuttyInclude(text, WIN_HOME), line);
    assertEquals(ensureInclude(text, WIN_HOME), { text, changed: false });
  }
  // Missing, or only inside a Host block: added at the top, the rest byte for byte.
  const mine = "Host web\r\n  User me\r\nInclude qutty.conf\r\n";
  assertEquals(hasQuttyInclude(mine, WIN_HOME), false);
  assertEquals(ensureInclude(mine, WIN_HOME), {
    text: `Include ~/.ssh/qutty.conf\n\n${mine}`,
    changed: true,
  });
});

/** A config file system keyed by Windows paths (any separator and case), its glob answering backslashes. */
function windowsFs(files: Record<string, string>): SshConfigFs {
  const key = (p: string) => p.replaceAll("\\", "/").toLowerCase();
  const byKey = new Map(Object.entries(files).map(([p, t]) => [key(p), t]));
  return {
    readText: (path) => Promise.resolve(byKey.get(key(path))),
    glob: (pattern) => {
      const re = new RegExp(
        `^${
          key(pattern).replace(/[.+^${}()|\\]/g, "\\$&").replace(/\*/g, "[^/]*")
        }$`,
      );
      return Promise.resolve(
        Object.keys(files).filter((f) => re.test(key(f))).sort(),
      );
    },
  };
}

Deno.test("ssh config on Windows: hosts through Includes, qutty.conf listed once and editable", async () => {
  const fs = windowsFs({
    [String.raw`C:\Users\me\.ssh\config`]:
      "Include config.d/*\nInclude ~/.ssh/qutty.conf\nHost main\n",
    [String.raw`C:\Users\me\.ssh\config.d\10-a.conf`]: "Host a\n",
    [String.raw`C:\Users\me\.ssh\qutty.conf`]: "Host saved\n",
  });
  const hosts = await loadSshHosts(WIN_HOME, fs);
  assertEquals(hosts.map((h) => [h.alias, h.editable]), [
    ["a", false],
    ["main", false],
    ["saved", true],
  ]);
});

Deno.test("ssh on Windows: the system OpenSSH and the ssh-agent service state", () => {
  assertEquals(
    windowsOpenSshPath("scp", String.raw`C:\Windows`),
    String.raw`C:\Windows\System32\OpenSSH\scp.exe`,
  );
  assertEquals(
    windowsOpenSshPath("ssh", "D:\\WINNT\\"),
    String.raw`D:\WINNT\System32\OpenSSH\ssh.exe`,
  );
  const running = `SERVICE_NAME: ssh-agent
        TYPE               : 10  WIN32_OWN_PROCESS
        STATE              : 4  RUNNING
                                (STOPPABLE, NOT_PAUSABLE, IGNORES_SHUTDOWN)`;
  assertEquals(agentServiceRunning(running), true);
  assertEquals(
    agentServiceRunning(running.replace("4  RUNNING", "1  STOPPED")),
    false,
  );
  assertEquals(
    agentServiceRunning(
      "[SC] EnumQueryServicesStatus:OpenService FAILED 1060:\n\nThe specified service does not exist as an installed service.",
    ),
    false,
  );
});

Deno.test({
  name:
    "ssh service on Windows: the tile runs the system ssh; forwards say there is no master",
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const home = await Deno.makeTempDir({ prefix: "qutty-ssh-win-" });
    try {
      const svc = new SshService({
        home,
        os: "windows",
        emit: () => {},
        program: (name) =>
          Promise.resolve(windowsOpenSshPath(name, "C:\\Windows")),
        agentRunning: () => Promise.resolve(false),
      });
      const cmd = await svc.command({ host: "h.example", user: "u" });
      assertEquals(
        cmd.program,
        String.raw`C:\Windows\System32\OpenSSH\ssh.exe`,
      );
      assertEquals(cmd.args, [
        "-o",
        "SendEnv=COLORTERM",
        "-o",
        "SendEnv=TERM_PROGRAM",
        "--",
        "u@h.example",
      ]);
      assert(!cmd.args.some((a) => a.startsWith("Control")));
      assert((await Deno.stat(join(home, ".ssh"))).isDirectory);
      assertEquals(await svc.forwards({ alias: "web" }), {
        master: false,
        active: [],
      });
      const err = await assertRejects(() =>
        svc.addForward({
          target: { alias: "web" },
          forward: {
            kind: "local",
            port: 8080,
            host: "localhost",
            hostPort: 80,
          },
        })
      );
      assertStringIncludes(String(err), "ControlMaster");
      assertEquals(svc.size, 0);
      await svc.dispose();
    } finally {
      await Deno.remove(home, { recursive: true });
    }
  },
});
