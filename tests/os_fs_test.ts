// desktop/libc.ts (the facade, on every OS) and its Windows side, desktop/os/fs-win32.ts, plus
// the shell32 wrappers of desktop/os/win32.ts.

import { assert, assertEquals, assertThrows } from "@std/assert";
import { join } from "@std/path";
import { ensureDir, renamePath, writeFileAtomic } from "../desktop/libc.ts";
import { removeTree } from "../desktop/os/remove.ts";
import * as win32fs from "../desktop/os/fs-win32.ts";
import {
  moveToRecycleBin,
  recycleOp,
  wideString,
} from "../desktop/os/win32.ts";
import { windowsOnly } from "./os_helpers.ts";

// The FFI library stays open for the process (not a leak).
const opts = { sanitizeResources: false };
const bytes = (s: string) => new TextEncoder().encode(s);

/** The names in `dir`, sorted. */
async function names(dir: string): Promise<string[]> {
  const out: string[] = [];
  for await (const e of Deno.readDir(dir)) out.push(e.name);
  return out.sort();
}

Deno.test(
  "libc facade: ensureDir, writeFileAtomic and renamePath on this OS",
  opts,
  async () => {
    const root = await Deno.makeTempDir({ prefix: "qutty-os-fs-" });
    try {
      const dir = join(root, "sub");
      ensureDir(dir, 0o755);
      ensureDir(dir, 0o755); // an existing folder is fine
      assert((await Deno.stat(dir)).isDirectory);

      const file = join(dir, "a.json");
      writeFileAtomic(file, bytes("one"), 0o600);
      assertEquals(await Deno.readTextFile(file), "one");
      writeFileAtomic(file, bytes("two, longer"), 0o600); // replaces
      assertEquals(await Deno.readTextFile(file), "two, longer");
      writeFileAtomic(file, new Uint8Array(0), 0o600); // empty
      assertEquals(await Deno.readTextFile(file), "");
      assertEquals(await names(dir), ["a.json"]); // no temp file left

      const other = join(dir, "b.json");
      writeFileAtomic(other, bytes("b"), 0o600);
      renamePath(other, file); // replaces the target
      assertEquals(await Deno.readTextFile(file), "b");
      assertEquals(await names(dir), ["a.json"]);

      assertThrows(() => renamePath(join(dir, "missing"), file));
      assertThrows(() =>
        writeFileAtomic(join(root, "no", "such", "x"), bytes("x"), 0o600)
      );

      // Recursive ensureDir creates nested parents in one call.
      const nested = join(root, "deep", "nested", "folder");
      ensureDir(nested, 0o700);
      assert((await Deno.stat(nested)).isDirectory);

      // removeTree removes nested directories and never follows symlinks into outside folders.
      const outside = join(root, "outside");
      ensureDir(outside, 0o700);
      const keep = join(outside, "keep.txt");
      writeFileAtomic(keep, bytes("keep"), 0o600);
      writeFileAtomic(join(nested, "leaf.txt"), bytes("leaf"), 0o600);
      if (Deno.build.os !== "windows") {
        await Deno.symlink(outside, join(nested, "link-outside"));
      }
      await removeTree(join(root, "deep"));
      assertEquals(await Deno.readTextFile(keep), "keep");
      await Deno.stat(join(root, "deep")).then(
        () => {
          throw new Error("expected deep to be removed");
        },
        () => {},
      );
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  },
);

Deno.test(
  "fs-posix: writeFileAtomic enforces exact mode via fchmod, cleans up temp files, and does not follow target symlinks",
  { ...opts, ignore: Deno.build.os === "windows" },
  async () => {
    const root = await Deno.makeTempDir({ prefix: "qutty-posix-atomic-" });
    try {
      // Exact mode (0o600) is enforced regardless of umask.
      const secret = join(root, "secret.json");
      writeFileAtomic(secret, bytes('{"ok":true}'), 0o600);
      const st = await Deno.lstat(secret);
      assertEquals((st.mode ?? 0) & 0o777, 0o600);

      // Failed rename (target is a directory -> EISDIR) must unlink the random temp file.
      const dirTarget = join(root, "existing-dir");
      ensureDir(dirTarget, 0o700);
      assertThrows(() => writeFileAtomic(dirTarget, bytes("nope"), 0o600));
      const remaining = await names(root);
      assertEquals(
        remaining.filter((n) => n.endsWith(".tmp")),
        [],
        `leaked temp files: ${remaining.join(", ")}`,
      );

      // Target symlink is atomically replaced without modifying the pointed-to file.
      const victim = join(root, "victim.txt");
      writeFileAtomic(victim, bytes("untouched"), 0o600);
      const link = join(root, "target-link");
      await Deno.symlink(victim, link);
      writeFileAtomic(link, bytes("replaced"), 0o600);
      assertEquals(await Deno.readTextFile(victim), "untouched");
      assertEquals(await Deno.readTextFile(link), "replaced");
      const linkStat = await Deno.lstat(link);
      assertEquals(linkStat.isSymlink, false);
      assertEquals((linkStat.mode ?? 0) & 0o777, 0o600);
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  },
);

Deno.test("wideString: NUL-terminated UTF-16", () => {
  assertEquals([...wideString("aé")], [0x61, 0xe9, 0]);
  assertEquals([...wideString("😀")], [0xd83d, 0xde00, 0]);
  assertEquals([...wideString("")], [0]);
});

Deno.test("recycleOp: SHFILEOPSTRUCTW's 64-bit layout", () => {
  const from = wideString("C:\\x\0");
  const op = recycleOp(from);
  const v = new DataView(op.buffer);
  assertEquals(op.length, 56);
  assertEquals(v.getBigUint64(0, true), 0n); // hwnd
  assertEquals(v.getUint32(8, true), 3); // FO_DELETE
  const ptr = Deno.UnsafePointer.of(from);
  assertEquals(v.getBigUint64(16, true), BigInt(Deno.UnsafePointer.value(ptr)));
  assertEquals(v.getBigUint64(24, true), 0n); // pTo
  // FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT
  assertEquals(v.getUint16(32, true), 0x40 | 0x10 | 0x400 | 0x4);
  assertEquals(v.getInt32(36, true), 0); // fAnyOperationsAborted
});

Deno.test(
  "fs-win32: Unicode names, forward slashes, the error codes",
  { ...opts, ignore: windowsOnly },
  async () => {
    const root = await Deno.makeTempDir({ prefix: "qutty-win32-" });
    try {
      const dir = `${root.replaceAll("\\", "/")}/ñ 日本`;
      win32fs.ensureDir(dir, 0o700);
      const file = `${dir}/état.txt`;
      win32fs.writeFileAtomic(file, bytes("héllo"), 0o600);
      assertEquals(
        await Deno.readTextFile(join(root, "ñ 日本", "état.txt")),
        "héllo",
      );

      // A missing folder: ERROR_PATH_NOT_FOUND (3), and no temp file anywhere.
      const err = assertThrows(() =>
        win32fs.writeFileAtomic(`${root}\\missing\\x.txt`, bytes("x"), 0o600)
      );
      assert(String(err).includes("error 3"), String(err));
      // A missing source: ERROR_FILE_NOT_FOUND (2), not retried as a sharing violation.
      const err2 = assertThrows(() =>
        win32fs.renamePath(`${root}\\nope`, file)
      );
      assert(String(err2).includes("error 2"), String(err2));
      assertEquals(await names(dir), ["état.txt"]);
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  },
);

Deno.test(
  "fs-win32: a target held open without FILE_SHARE_DELETE fails cleanly after the retries",
  { ...opts, ignore: windowsOnly },
  async () => {
    const root = await Deno.makeTempDir({ prefix: "qutty-win32-" });
    try {
      const file = join(root, "held.json");
      await Deno.writeTextFile(file, "old");
      // Deno's open does not share delete access, so nothing may replace the file meanwhile:
      // ERROR_ACCESS_DENIED (5) once the bounded retries run out.
      const reader = await Deno.open(file, { read: true });
      try {
        const err = assertThrows(() =>
          win32fs.writeFileAtomic(file, bytes("new"), 0o600)
        );
        assert(String(err).includes("error 5"), String(err));
      } finally {
        reader.close();
      }
      // The old file is intact and the temp file is gone.
      assertEquals(await Deno.readTextFile(file), "old");
      assertEquals(await names(root), ["held.json"]);
      // Once the reader lets go, the same write goes through.
      win32fs.writeFileAtomic(file, bytes("new"), 0o600);
      assertEquals(await Deno.readTextFile(file), "new");
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  },
);

Deno.test(
  "win32: moveToRecycleBin removes the files",
  { ...opts, ignore: windowsOnly },
  async () => {
    const root = await Deno.makeTempDir({ prefix: "qutty-recycle-" });
    try {
      const a = join(root, "a.txt");
      const b = join(root, "b c.txt");
      await Deno.writeTextFile(a, "a");
      await Deno.writeTextFile(b, "b");
      moveToRecycleBin([a, b]);
      assertEquals(await names(root), []);
      moveToRecycleBin([]); // nothing to do
    } finally {
      await Deno.remove(root, { recursive: true });
    }
  },
);
