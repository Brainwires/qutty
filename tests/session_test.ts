// Detachable sessions end to end in the app's process: the real `pty` and `session` extensions
// (desktop/pty.ts, desktop/session.ts) with real shells, driven through their handlers with a fake
// extension host whose windows open, close and quit (tests/session_helpers.ts).
//
// - a window's terminals' events reach that window only, and another window cannot touch them;
// - closing the window detaches its workspace: the shells keep running, output printed while no
//   window shows them is kept, and the window that shows the workspace next gets it in the replay
//   and the live output after it;
// - an exit while detached comes back with the replay; closing the tile releases the terminal;
// - ending a workspace kills its terminals; the app's quit kills the rest;
// - the quit guard asks with the OS's message box (`host.confirm`), with no window open, and
//   answers with the user's choice;
// - the Window menu's "Close Window and End Its Shells" (`host.onWindowMenuItem`): the key window
//   closes, its workspace is ended after the close and its key forgotten; a busy agent is asked
//   about first; with no window open nothing happens.
//
// Run: deno test -A tests/

import { assert, assertEquals, assertRejects } from "@std/assert";
import { DesktopCapError } from "denext/desktop";
import ptyExt, { terminalSessions } from "../desktop/pty.ts";
import sessionExt, {
  closeAndEndFromMenu,
  closeQuestion,
  createAskEnd,
  createEndWindow,
  guardQuit,
  quitQuestion,
  type SessionEndWindow,
  type SessionJoin,
} from "../desktop/session.ts";
import { workspaces } from "../desktop/workspace-host.ts";
import {
  forgetEndedWorkspaces,
  shareRuntimeWindows,
} from "../desktop/windows.ts";
import { CLOSE_AND_END_ITEM } from "../lib/workspace/windows.ts";
import { HAS_SH, marker, warmUp } from "./pty_helpers.ts";
import {
  ctxOf,
  fakeExtensionHost,
  fakeRuntimeWindows,
  until,
} from "./session_helpers.ts";
import { posixOnly } from "./os_helpers.ts";

await warmUp();

const ignore = posixOnly || !HAS_SH;
const SH = { cols: 80, rows: 24, shell: "/bin/sh", cwd: "/tmp" };
const pty = ptyExt.methods;
const session = sessionExt.methods;

/** A fresh app: both extensions set up on one fake host, the registry empty. */
function app(windows: Parameters<typeof fakeExtensionHost>[0]) {
  workspaces.clear();
  const fake = fakeExtensionHost(windows);
  ptyExt.setup(fake.host);
  sessionExt.setup(fake.host);
  return fake;
}

const join = async (window: string): Promise<SessionJoin> =>
  await session.join.handler({}, ctxOf(window));

Deno.test({
  name:
    "session: a closed window's shells keep running and come back with what they printed",
  ignore,
  // The fake host's windows never really go away; the shells are reaped at the quit below.
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const fake = app([
      { id: "main", kind: "main", key: "ws-a" },
      { id: "w2", kind: "window", key: "ws-b" },
    ]);
    assertEquals((await join("main")).workspace.id, "ws-a");
    assertEquals((await join("w2")).workspace.id, "ws-b");
    const a1 = await pty.spawn.handler(SH, ctxOf("main"));
    const a2 = await pty.spawn.handler(SH, ctxOf("main"));
    const b = await pty.spawn.handler(SH, ctxOf("w2"));
    try {
      // Events go to the owner window only.
      const mk = marker("routed");
      await pty.write.handler(
        { id: a1.id, data: `${mk.cmd}\r` },
        ctxOf("main"),
      );
      await until(
        "a1's output",
        () => fake.text(a1.id, "main").includes(mk.text),
      );
      assertEquals(fake.text(a1.id, "w2"), "");
      assert(
        !fake.events.some((e) => e.event === "data" && e.window === undefined),
      );
      // Another window's calls cannot reach it.
      await assertRejects(
        () => pty.write.handler({ id: a1.id, data: "x" }, ctxOf("w2")),
        DesktopCapError,
        "no such terminal",
      );

      // a1 prints after its window is gone; a2 exits while detached.
      await pty.write.handler({
        id: a1.id,
        data: "sleep 1; echo DETACHED_$((6*7))\r",
      }, ctxOf("main"));
      await pty.write.handler(
        { id: a2.id, data: "sleep 1; exit 3\r" },
        ctxOf("main"),
      );
      await fake.close("main");
      assertEquals(
        workspaces.list().find((w) => w.id === "ws-a")?.state,
        "detached",
      );
      assertEquals(terminalSessions().ownerOf(a1.id), undefined);
      const sent = fake.events.length;
      await new Promise((r) => setTimeout(r, 2000));
      assert(
        terminalSessions().host.isRunning(a1.id),
        "a1 died with its window",
      );
      // Nothing was sent anywhere for the detached terminals.
      assert(
        !fake.events.slice(sent).some((e) =>
          [a1.id, a2.id].includes((e.data as { id: string }).id)
        ),
      );

      // The workspace's window opens again (its key): the page joins and gets both back.
      fake.open({ id: "w3", kind: "window", key: "ws-a" });
      const back = await join("w3");
      assertEquals(back.workspace.id, "ws-a");
      const r1 = back.ptys.find((p) => p.id === a1.id)!;
      const r2 = back.ptys.find((p) => p.id === a2.id)!;
      assert(
        r1.data.includes("DETACHED_42"),
        "the detached output is replayed",
      );
      assert(r1.data.includes(mk.text), "so is what came before");
      assertEquals(r1.exit, undefined);
      assertEquals([r1.cols, r1.rows], [80, 24]);
      assert(r1.seq > 0 && !r1.truncated);
      assertEquals(r2.exit?.exitCode, 3, "the exit while detached comes back");
      // Live output continues to the new window.
      const mk2 = marker("back");
      await pty.write.handler({ id: a1.id, data: `${mk2.cmd}\r` }, ctxOf("w3"));
      await until(
        "output after the reattach",
        () => fake.text(a1.id, "w3").includes(mk2.text),
      );

      // Closing the ended tile releases its terminal; the workspace keeps a1.
      pty.kill.handler({ id: a2.id }, ctxOf("w3"));
      await until(
        "a2 released",
        () => !workspaces.ptysOf("ws-a").includes(a2.id),
      );
      // Closing a running tile kills it; its exit still reaches the window, then it is released.
      pty.kill.handler({ id: a1.id }, ctxOf("w3"));
      await until("a1's exit", () => fake.exited(a1.id, "w3"));
      await until("a1 released", () => workspaces.ptysOf("ws-a").length === 0);

      // Ending ws-b kills its shell.
      const ended = session.end.handler({ id: "ws-b" }) as {
        ended: number;
      };
      assertEquals(ended.ended, 1);
      await until("b killed", () => !terminalSessions().host.isRunning(b.id));
    } finally {
      await fake.quit();
    }
    assertEquals(terminalSessions().size, 0);
  },
});

Deno.test({
  name:
    "session: the quit kills detached terminals too; a reload gets its terminals back",
  ignore,
  sanitizeOps: false,
  sanitizeResources: false,
  fn: async () => {
    const fake = app([{ id: "main", kind: "main", key: "ws-q" }]);
    await join("main");
    const t = await pty.spawn.handler(SH, ctxOf("main"));
    // A reload is no close: the same window joins again and takes the terminal back.
    const again = await join("main");
    assertEquals(again.ptys.map((p) => p.id), [t.id]);
    await fake.close("main");
    assert(terminalSessions().host.isRunning(t.id));
    await fake.quit();
    await until(
      "killed by the quit",
      () => !terminalSessions().host.isRunning(t.id),
    );
    assertEquals(workspaces.list(), []);
  },
});

Deno.test("session: save needs a joined window and an object of bounded size", async () => {
  workspaces.clear();
  const bad = await session.save.input["~standard"].validate({ snapshot: "x" });
  assert("issues" in bad && bad.issues?.length === 1);
  const big = await session.save.input["~standard"].validate({
    snapshot: { s: "x".repeat(300 * 1024) },
  });
  assert("issues" in big && big.issues?.length === 1);
  try {
    session.save.handler({ snapshot: {} }, ctxOf("nobody"));
    throw new Error("saved for a window that joined nothing");
  } catch (e) {
    assert(e instanceof DesktopCapError && e.code === "not_found");
  }
});

/** A detached workspace `ws-1` whose terminal `p1` runs a busy agent, and no window open. */
function busyDetached(): void {
  workspaces.clear();
  workspaces.join("w1", "ws-1");
  workspaces.addPty("ws-1", "p1");
  workspaces.windowClosed("w1");
  workspaces.setBusyProvider(() => [{ ptyId: "p1", name: "claude" }]);
}

Deno.test("session: Cmd+Q with a busy agent asks with the OS's message box, with no window open, and answers with the choice", async () => {
  busyDetached();
  const fake = fakeExtensionHost([]);
  const off = guardQuit(fake.host);
  try {
    // Cancel: the guard refuses the quit.
    fake.reply = () => Promise.resolve(1);
    assertEquals(await fake.beforeQuit(), false);
    assertEquals(fake.confirms, [
      quitQuestion([{ ptyId: "p1", name: "claude" }]),
    ]);
    assertEquals(fake.confirms[0].message, "An agent is still working");
    assertEquals(fake.confirms[0].buttons, ["Quit Anyway", "Cancel"]);
    assertEquals([fake.confirms[0].defaultId, fake.confirms[0].cancelId], [
      1,
      1,
    ]);
    assert(fake.confirms[0].detail?.includes("claude"));
    // Dismissed without a button: refused too.
    fake.reply = () => Promise.resolve(null);
    assertEquals(await fake.beforeQuit(), false);

    // The guard waits for the answer (Denext 4.16 stops its deadline while the box is up). A
    // second quit meanwhile is refused without a second box; Quit Anyway lets the first go on.
    let press: (n: number) => void = () => {};
    fake.reply = () => new Promise((r) => press = r);
    let answered: boolean | undefined;
    const first = fake.beforeQuit().then((ok) => answered = ok);
    await new Promise((r) => setTimeout(r, 0));
    assertEquals(answered, undefined, "still asking");
    assertEquals(await fake.beforeQuit(), false);
    assertEquals(fake.confirms.length, 3);
    press(0);
    await first;
    assertEquals(answered, true);
    assertEquals(fake.quits, 0, "the guard never quits on its own");

    // A runtime without message boxes: this quit is refused, the next one goes through.
    fake.reply = () =>
      Promise.reject(new DesktopCapError("unsupported", "no message boxes"));
    assertEquals(await fake.beforeQuit(), false);
    assertEquals(await fake.beforeQuit(), true);

    // No busy agent: no question.
    workspaces.setBusyProvider(undefined);
    const asked = fake.confirms.length;
    assertEquals(await fake.beforeQuit(), true);
    assertEquals(fake.confirms.length, asked);
  } finally {
    off();
    workspaces.setBusyProvider(undefined);
    workspaces.clear();
  }
});

/** A fake of the runtime's windows the menu item closes through: `close` closes on the host. */
function closingWindows(fake: ReturnType<typeof fakeExtensionHost>) {
  const closed: string[] = [];
  shareRuntimeWindows({
    get: (id: string) =>
      ({
        close: () => {
          closed.push(id);
          void fake.close(id);
        },
      }) as never,
  });
  return closed;
}

Deno.test("session: Close Window and End Its Shells closes the key window, then forgets its key", async () => {
  const fake = app([
    { id: "w1", kind: "window", key: "ws-1" },
    { id: "w2", kind: "window", key: "ws-2" },
  ]);
  const runtime = fakeRuntimeWindows();
  const off = forgetEndedWorkspaces(workspaces, runtime);
  const closed = closingWindows(fake);
  try {
    await join("w1");
    await join("w2");
    workspaces.addPty("ws-1", "p1");
    // The click comes once, with the key window (here not the one used last).
    session.focus.handler({}, ctxOf("w2"));
    await fake.menuItem(CLOSE_AND_END_ITEM, { id: "w1", key: "ws-1" });
    assertEquals(closed, ["w1"]);
    assertEquals(fake.confirms, [], "no busy agent: nothing to ask");
    // Its workspace is ended once the window has closed, then its key is forgotten.
    await until("ws-1 ended", () => !workspaces.has("ws-1"));
    assertEquals(runtime.forgotten, ["ws-1"]);
    assert(workspaces.has("ws-2"));
    // With no window open, or another item, nothing happens.
    await fake.menuItem(CLOSE_AND_END_ITEM, null);
    await fake.menuItem("something-else", { id: "w2", key: "ws-2" });
    assertEquals(closed, ["w1"]);
    // A window that shows no workspace has nothing to end.
    await fake.menuItem(CLOSE_AND_END_ITEM, { id: "w9" });
    assertEquals(closed, ["w1"]);
  } finally {
    shareRuntimeWindows({ get: () => undefined });
    off();
    await fake.quit();
  }
});

Deno.test("session: End workspace from the page ends the calling window's workspace once it has closed", async () => {
  const fake = app([{ id: "w2", kind: "window", key: "ws-2" }]);
  const runtime = fakeRuntimeWindows();
  const off = forgetEndedWorkspaces(workspaces, runtime);
  try {
    await join("w2");
    const endWindow = (window: string) =>
      session.endWindow.handler({}, ctxOf(window)) as Promise<
        SessionEndWindow
      >;
    assertEquals(await endWindow("w2"), { close: true });
    assert(workspaces.has("ws-2"));
    await fake.close("w2");
    assertEquals(runtime.forgotten, ["ws-2"]);
    // A window that never joined has nothing to end.
    assertEquals(await endWindow("w9"), { close: false });
  } finally {
    off();
    await fake.quit();
  }
});

Deno.test("session: Close Window and End Its Shells asks first when an agent there is busy", async () => {
  workspaces.clear();
  const fake = fakeExtensionHost([]);
  const closed: string[] = [];
  const off = closeAndEndFromMenu(
    fake.host,
    createAskEnd(fake.host),
    (id) => void closed.push(id),
  );
  try {
    workspaces.join("w1", "ws-1");
    workspaces.addPty("ws-1", "p1");
    workspaces.join("w2", "ws-2");
    workspaces.addPty("ws-2", "p2");
    workspaces.setBusyProvider(() => [
      { ptyId: "p1", name: "claude" },
      { ptyId: "p2", name: "codex" },
    ]);
    const w1 = { id: "w1", key: "ws-1" };
    // Cancel: nothing closes, nothing is ended.
    fake.reply = () => Promise.resolve(1);
    await fake.menuItem(CLOSE_AND_END_ITEM, w1);
    assertEquals(fake.confirms, [
      closeQuestion([{ ptyId: "p1", name: "claude" }]),
    ]);
    assertEquals(
      fake.confirms[0].message,
      "An agent is still working in this window",
    );
    assertEquals(fake.confirms[0].buttons, ["Close and End", "Cancel"]);
    assert(!fake.confirms[0].detail?.includes("codex"), "only this window's");
    assertEquals(closed, []);
    // While the box is up, another click is turned down rather than stacking a second box.
    let press: (n: number | null) => void = () => {};
    fake.reply = () => new Promise((r) => press = r);
    const asking = fake.menuItem(CLOSE_AND_END_ITEM, w1);
    await fake.menuItem(CLOSE_AND_END_ITEM, w1);
    assertEquals(fake.confirms.length, 2);
    // Close and End: the window closes, and its workspace is ended once it has.
    press(0);
    await asking;
    assertEquals(closed, ["w1"]);
    workspaces.windowClosed("w1");
    assert(!workspaces.has("ws-1"));
    // A runtime without message boxes: the busy window is not closed.
    fake.reply = () => Promise.reject(new DesktopCapError("unsupported", "x"));
    await fake.menuItem(CLOSE_AND_END_ITEM, { id: "w2", key: "ws-2" });
    assertEquals(closed, ["w1"]);
    assert(workspaces.has("ws-2"));
    // The window closed (detached) while the box was up: nothing is closed or ended then.
    fake.reply = () => new Promise((r) => press = r);
    const late = fake.menuItem(CLOSE_AND_END_ITEM, { id: "w2", key: "ws-2" });
    await new Promise((r) => setTimeout(r, 0));
    workspaces.windowClosed("w2");
    press(0);
    await late;
    assertEquals(closed, ["w1"]);
    assert(workspaces.has("ws-2"));
  } finally {
    off();
    workspaces.setBusyProvider(undefined);
    workspaces.clear();
  }
});

Deno.test("session: the close button set to end the shells asks about a busy agent, in any window", async () => {
  workspaces.clear();
  const fake = fakeExtensionHost([]);
  const endWindow = createEndWindow(createAskEnd(fake.host));
  try {
    workspaces.join("w1", "ws-1");
    workspaces.addPty("ws-1", "p1");
    workspaces.join("w2", "ws-2");
    workspaces.addPty("ws-2", "p2");
    workspaces.join("w3", "ws-3");
    workspaces.addPty("ws-3", "p3");
    // w1 was used last; the close button of w2 (behind it) still acts for w2.
    workspaces.focused("w1");
    workspaces.setBusyProvider(() => [{ ptyId: "p2", name: "claude" }]);
    fake.reply = () => Promise.resolve(1);
    assertEquals(await endWindow("w2", true), { close: false });
    assertEquals(fake.confirms, [
      closeQuestion([{ ptyId: "p2", name: "claude" }]),
    ]);
    // Asked again at once: "Close and End" ends it once it has closed.
    fake.reply = () => Promise.resolve(0);
    assertEquals(await endWindow("w2", true), { close: true });
    assertEquals(fake.confirms.length, 2);
    // Nothing busy in w3: no question.
    assertEquals(await endWindow("w3", true), { close: true });
    assertEquals(fake.confirms.length, 2);
    // While a box is up, another confirmed end is turned down rather than stacking a second box.
    workspaces.setBusyProvider(() => [{ ptyId: "p1", name: "codex" }]);
    let press: (n: number | null) => void = () => {};
    fake.reply = () => new Promise((r) => press = r);
    const asking = endWindow("w1", true);
    assertEquals(await endWindow("w1", true), { close: false });
    press(0);
    assertEquals(await asking, { close: true });
    // Without `confirm`, the page asked already: no box.
    workspaces.join("w4", "ws-4");
    workspaces.addPty("ws-4", "p4");
    workspaces.setBusyProvider(() => [{ ptyId: "p4", name: "codex" }]);
    assertEquals(await endWindow("w4"), { close: true });
    assertEquals(fake.confirms.length, 3);
  } finally {
    workspaces.setBusyProvider(undefined);
    workspaces.clear();
  }
});
