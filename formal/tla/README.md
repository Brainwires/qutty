# Qutty TLA+ Async Concurrency Specifications (`formal/tla/`)

Concise TLA+ specifications modeling the three highest-risk asynchronous
concurrency kernels in Qutty, designed for exhaustive bounded model checking
with [TLC](https://lamport.azurewebsites.net/tla/tla.html).

## Specifications & Safety Invariants

| Spec                                                 | Qutty Source                                                          | Key Safety Invariants                                                                                                                                                                                                                                                                                                         |
| ---------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`NativeViewLifecycle.tla`](NativeViewLifecycle.tla) | `lib/web/native-engine.ts`                                            | `ClosedNeverResurrectsShown` (closed view never re-shows native layer even if `setVisible(true)` was in flight), `ClosedNeverLeaksSnapshot` (mid-capture `close()` never leaves or mounts a snapshot `<img>`), `NoZombieFocusAfterClose`, `FocusRequiresShown`                                                                |
| [`PtyDaemonProtocol.tla`](PtyDaemonProtocol.tla)     | `desktop/kept-shells.ts`, `desktop/ptyd.ts`, `desktop/ptyd-client.ts` | `ReplayBeforeLiveOrder` (strict monotonic delivery of replay before live output during `adopt`), `NoPrematureProbeIdleExit` (silent sidecar probes before `startChecked` never kill the daemon), `NoIdleExitWhileActive`, `CleanExitClearsLiveFile`, `KeptShellRequiresRunningDaemon`                                         |
| [`FdReactorSafety.tla`](FdReactorSafety.tla)         | `desktop/hub-socket.ts`                                               | `NoDoubleClose` (`libc().close(fd)` invoked at most once per fd generation), `NoCloseWhileWriteInFlight` (no `close()` while nonblocking FFI `send()` is running on Deno's thread pool), `NoCloseWhileInPollRound` (deferred `#closeAfterPoll` prevents ABA fd reuse mid-round), `WatchedAlwaysOpen`, `ClosedHasZeroInflight` |

## Running TLC Locally

With the TLA+ Toolbox or `tla2tools.jar` installed (Java 11+):

```bash
# 1. NativeViewLifecycle (no constants required)
java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC \
  -workers auto \
  -config <(printf 'SPECIFICATION Spec\nINVARIANT Safety\n') \
  formal/tla/NativeViewLifecycle.tla

# 2. PtyDaemonProtocol (MaxSeq = 3)
java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC \
  -workers auto \
  -config <(printf 'SPECIFICATION Spec\nINVARIANT Safety\nCONSTANT MaxSeq = 3\n') \
  formal/tla/PtyDaemonProtocol.tla

# 3. FdReactorSafety (2 FDs, 2 generations, 2 concurrent in-flight writes)
java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC \
  -workers auto \
  -config <(printf 'SPECIFICATION Spec\nINVARIANT Safety\nCONSTANTS\n  FDs = {1, 2}\n  MaxGen = 2\n  MaxInflight = 2\n') \
  formal/tla/FdReactorSafety.tla
```
