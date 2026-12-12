import { assertEquals, assertRejects } from "@std/assert";
import {
  isPasswordPrompt,
  PasswordPromptTracker,
  proxyFolderName,
} from "../lib/terminal-password-detect.ts";
import { LinkService, openCommand } from "../desktop/links.ts";

Deno.test("isPasswordPrompt: detects common interactive password & passphrase prompts", () => {
  assertEquals(isPasswordPrompt("Password: "), true);
  assertEquals(isPasswordPrompt("[sudo] password for alice: "), true);
  assertEquals(
    isPasswordPrompt(
      "Enter passphrase for key '/Users/alice/.ssh/id_ed25519': ",
    ),
    true,
  );
  assertEquals(isPasswordPrompt("\x1b[1;33mVerification code:\x1b[0m "), true);
  assertEquals(isPasswordPrompt("Current password:"), true);
  assertEquals(isPasswordPrompt("Enter PIN for PIV:"), true);
  assertEquals(isPasswordPrompt("user@host:~/project$ "), false);
  assertEquals(isPasswordPrompt("echo Password:"), false);
});

Deno.test("PasswordPromptTracker: handles chunked output, Enter/Ctrl-C clear, and per-tile isolation", () => {
  const tracker = new PasswordPromptTracker();
  assertEquals(tracker.onOutput("t1", "Pass"), false);
  assertEquals(tracker.onOutput("t1", "word: "), true);
  assertEquals(tracker.isSecure("t1"), true);
  assertEquals(tracker.isSecure("t2"), false);

  // Typing password chars keeps secure mode active
  assertEquals(tracker.onInput("t1", "s"), true);
  assertEquals(tracker.onInput("t1", "ecret"), true);
  assertEquals(tracker.isSecure("t1"), true);

  // Pressing Enter clears secure mode
  assertEquals(tracker.onInput("t1", "\r"), false);
  assertEquals(tracker.isSecure("t1"), false);

  // Ctrl-C also clears secure mode
  assertEquals(tracker.onOutput("t2", "[sudo] password for bob: "), true);
  assertEquals(tracker.onInput("t2", "\x03"), false);
  assertEquals(tracker.isSecure("t2"), false);

  // OSC 133 command done clears secure mode
  assertEquals(tracker.onOutput("t1", "Passphrase: "), true);
  assertEquals(tracker.clear("t1"), true);
  assertEquals(tracker.isSecure("t1"), false);
});

Deno.test("proxyFolderName: formats home, root, and nested folder names cleanly", () => {
  assertEquals(proxyFolderName("/Users/alice", "/Users/alice"), "~");
  assertEquals(proxyFolderName("/Users/alice/", "/Users/alice"), "~");
  assertEquals(
    proxyFolderName("/Users/alice/Source/qutty", "/Users/alice"),
    "qutty",
  );
  assertEquals(proxyFolderName("/", "/Users/alice"), "/");
});

Deno.test("Quick Look: openCommand and LinkService support macOS qlmanage -p and reject non-macOS", async () => {
  assertEquals(openCommand("darwin", "quicklook", "/tmp/demo.png"), [
    "/usr/bin/qlmanage",
    "-p",
    "/tmp/demo.png",
  ]);

  const calls: { program: string; args: string[] }[] = [];
  const fakeRunner = {
    run(program: string, args: string[]) {
      calls.push({ program, args });
      return Promise.resolve({ code: 0, out: "" });
    },
  };
  const fakeStat = () =>
    Promise.resolve({ isFile: true, isDirectory: false, mode: 0o644 });

  const macSvc = new LinkService({
    runner: fakeRunner,
    stat: fakeStat,
    os: "darwin",
  });
  await macSvc.open({ kind: "quicklook", path: "/tmp/demo.png" });
  assertEquals(calls, [{
    program: "/usr/bin/qlmanage",
    args: ["-p", "/tmp/demo.png"],
  }]);

  const linuxSvc = new LinkService({
    runner: fakeRunner,
    stat: fakeStat,
    os: "linux",
  });
  await assertRejects(
    () => linuxSvc.open({ kind: "quicklook", path: "/tmp/demo.png" }),
    Error,
    "macOS",
  );
});
