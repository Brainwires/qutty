// desktop/os/env.ts: every OS branch, on any machine (the OS and the env are parameters).

import { assertEquals } from "@std/assert";
import {
  appSupportDir,
  envKey,
  homeDir,
  hostOs,
  mergeEnv,
  pathDelimiter,
  pathDelimiterOf,
  tempDir,
} from "../desktop/os/env.ts";

/** An env reader over a fixed table. */
const envOf = (vars: Record<string, string>) => (name: string) => vars[name];

Deno.test("hostOs and pathDelimiter match the running OS", () => {
  const os = Deno.build.os;
  assertEquals(hostOs, os === "darwin" || os === "windows" ? os : "linux");
  assertEquals(pathDelimiter, os === "windows" ? ";" : ":");
});

Deno.test("homeDir: HOME on macOS and Linux, USERPROFILE on Windows", () => {
  const vars = envOf({ HOME: "/home/me", USERPROFILE: "C:\\Users\\me" });
  assertEquals(homeDir("darwin", vars), "/home/me");
  assertEquals(homeDir("linux", vars), "/home/me");
  assertEquals(homeDir("windows", vars), "C:\\Users\\me");
  // Git Bash sets HOME; it is only a fallback on Windows.
  assertEquals(
    homeDir("windows", envOf({ HOME: "/c/Users/me" })),
    "/c/Users/me",
  );
  assertEquals(homeDir("windows", envOf({})), undefined);
  assertEquals(
    homeDir("linux", envOf({ USERPROFILE: "C:\\Users\\me" })),
    undefined,
  );
});

Deno.test("pathDelimiterOf: ; on Windows, : elsewhere", () => {
  assertEquals(pathDelimiterOf("windows"), ";");
  assertEquals(pathDelimiterOf("darwin"), ":");
  assertEquals(pathDelimiterOf("linux"), ":");
});

Deno.test("envKey: Windows finds a key whatever its case; POSIX is exact", () => {
  const env = { Path: "C:\\bin", HOME: "/h" };
  assertEquals(envKey(env, "PATH", "windows"), "Path");
  assertEquals(envKey(env, "path", "windows"), "Path");
  assertEquals(envKey(env, "HOME", "windows"), "HOME");
  assertEquals(envKey(env, "TERM", "windows"), "TERM");
  assertEquals(envKey(env, "PATH", "linux"), "PATH");
  assertEquals(envKey(env, "PATH", "darwin"), "PATH");
});

Deno.test("mergeEnv: POSIX names are case-sensitive, a plain overlay", () => {
  const out = mergeEnv(
    { Path: "a", HOME: "/h" },
    { PATH: "b", HOME: "/x" },
    "linux",
  );
  assertEquals(out, { Path: "a", PATH: "b", HOME: "/x" });
});

Deno.test("mergeEnv: Windows keeps one key per name, under base's spelling", () => {
  const base = {
    Path: "C:\\Windows",
    SystemRoot: "C:\\Windows",
    TEMP: "C:\\t",
  };
  const out = mergeEnv(base, {
    PATH: "C:\\bin;C:\\Windows",
    temp: "D:\\t",
    NEW: "1",
  }, "windows");
  assertEquals(out, {
    Path: "C:\\bin;C:\\Windows",
    SystemRoot: "C:\\Windows",
    TEMP: "D:\\t",
    NEW: "1",
  });
  // The inputs are not changed.
  assertEquals(base.Path, "C:\\Windows");
});

Deno.test("mergeEnv: duplicate spellings in base collapse (first spelling, last value)", () => {
  const out = mergeEnv({ Path: "a", PATH: "b" }, {}, "windows");
  assertEquals(out, { Path: "b" });
  assertEquals(
    Object.keys(mergeEnv({ Path: "a", PATH: "b" }, {}, "darwin")).length,
    2,
  );
});

Deno.test("appSupportDir: Denext's per-OS data folder", () => {
  const id = "org.qutty.Qutty";
  assertEquals(
    appSupportDir(id, "darwin", envOf({ HOME: "/Users/me" })),
    "/Users/me/Library/Application Support/org.qutty.Qutty",
  );
  assertEquals(
    appSupportDir(
      id,
      "windows",
      envOf({ USERPROFILE: "C:\\Users\\me", APPDATA: "D:\\Roam" }),
    ),
    "D:\\Roam\\org.qutty.Qutty",
  );
  assertEquals(
    appSupportDir(id, "windows", envOf({ USERPROFILE: "C:\\Users\\me" })),
    "C:\\Users\\me\\AppData\\Roaming\\org.qutty.Qutty",
  );
  assertEquals(
    appSupportDir(id, "linux", envOf({ HOME: "/home/me" })),
    "/home/me/.local/share/org.qutty.Qutty",
  );
  assertEquals(
    appSupportDir(
      id,
      "linux",
      envOf({ HOME: "/home/me", XDG_DATA_HOME: "/data" }),
    ),
    "/data/org.qutty.Qutty",
  );
  assertEquals(appSupportDir(id, "darwin", envOf({})), undefined);
  assertEquals(appSupportDir(id, "windows", envOf({})), undefined);
});

Deno.test("tempDir: /tmp on POSIX (short socket paths), TEMP on Windows", () => {
  assertEquals(
    tempDir("darwin", envOf({ TMPDIR: "/var/folders/x/T/" })),
    "/tmp",
  );
  assertEquals(tempDir("linux", envOf({})), "/tmp");
  assertEquals(
    tempDir("windows", envOf({ TEMP: "C:\\T", TMP: "C:\\U" })),
    "C:\\T",
  );
  assertEquals(tempDir("windows", envOf({ TMP: "C:\\U" })), "C:\\U");
  assertEquals(
    tempDir(
      "windows",
      envOf({ LOCALAPPDATA: "C:\\Users\\me\\AppData\\Local" }),
    ),
    "C:\\Users\\me\\AppData\\Local\\Temp",
  );
  assertEquals(tempDir("windows", envOf({})), "C:\\Windows\\Temp");
});
