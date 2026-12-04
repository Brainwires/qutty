// `ignore` predicates for suites tied to one OS family (not a test module itself):
//
//   Deno.test("...", { ignore: posixOnly }, async () => { ... });
//
// `posixOnly` marks a test that needs macOS or Linux: /bin/sh or a real bash / zsh, unix sockets,
// libc FFI, /proc, `nc`, file modes (chmod, 0600), POSIX signals or a PTY. It is ignored on
// Windows, so `deno task test` is green there with those suites skipped (listed, not silently
// dropped). `windowsOnly` is the reverse: a test of a Windows-only path (kernel32, the shell API).

/** True on Windows: the `ignore` of a test that only runs on macOS and Linux. */
export const posixOnly: boolean = Deno.build.os === "windows";

/** True off Windows: the `ignore` of a test that only runs on Windows. */
export const windowsOnly: boolean = Deno.build.os !== "windows";
