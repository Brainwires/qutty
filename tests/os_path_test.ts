// lib/os-path.ts: POSIX and Windows path shapes as plain strings, the same on every OS.

import { assert, assertEquals, assertFalse } from "@std/assert";
import {
  isAbsolutePath,
  isWindowsAbsolute,
  joinLike,
  parentDir,
  toSlashes,
} from "../lib/os-path.ts";

Deno.test("os path: absolute paths of both families", () => {
  for (
    const p of [
      "/",
      "/usr/bin",
      "C:\\",
      "C:\\Users\\x",
      "c:/x",
      "\\\\srv\\share",
    ]
  ) {
    assert(isAbsolutePath(p), p);
  }
  for (
    const p of ["", "x", "./x", "~/x", "C:", "C:x", "\\x", "\\\\", "src\\a.cs"]
  ) {
    assertFalse(isAbsolutePath(p), p);
  }
  assert(isWindowsAbsolute("D:/data"));
  assertFalse(isWindowsAbsolute("/usr"));
});

Deno.test("os path: join keeps the base's separator; parent by either separator", () => {
  assertEquals(joinLike("/home/x", ".qutty", "skins"), "/home/x/.qutty/skins");
  assertEquals(joinLike("/home/x/", "a"), "/home/x/a");
  assertEquals(joinLike("/", "a"), "/a");
  assertEquals(
    joinLike("C:\\Users\\x", ".qutty", "skins"),
    "C:\\Users\\x\\.qutty\\skins",
  );
  assertEquals(joinLike("C:/Users/x", "a"), "C:/Users/x/a");
  assertEquals(joinLike("C:\\Users\\x\\", ""), "C:\\Users\\x\\");
  assertEquals(parentDir("/a/b"), "/a");
  assertEquals(parentDir("/a"), "/");
  assertEquals(parentDir("/a/b/"), "/a");
  assertEquals(parentDir("C:\\a\\b"), "C:\\a");
  assertEquals(parentDir("C:\\a"), "C:\\");
  assertEquals(parentDir("C:/a"), "C:/");
  assertEquals(toSlashes("C:\\a\\b"), "C:/a/b");
});
