--------------------------- MODULE FdReactorSafety ---------------------------
(*
 * TLA+ Specification of Qutty's Libc FFI Socket Reactor & Connection Lifecycle
 * (`desktop/hub-socket.ts`: `FdReactor` + `FdConnection`).
 *
 * Models the concurrent FFI safety invariants for nonblocking `poll()` and `send()` running
 * on Deno's blocking thread pool:
 *   1. Deferred Close (`#inRound` & `#closeAfterPoll`):
 *      Closing an fd while a poll round is in progress (polling OR dispatching revents)
 *      MUST defer `libc().close(fd)` until the round completes, preventing `accept()` from
 *      reusing the same integer fd number mid-round and receiving stale revents.
 *   2. In-Flight Write Refcounting (`#inflight` / `inflightWrites`):
 *      `FdConnection.close()` sets `#shutdown = TRUE` (blocking new writes), waits until
 *      all in-flight FFI `libc().send()` calls finish, and only THEN calls `shutdown()` and
 *      `reactor.close(fd)` — preventing use-after-close / write-to-reused-fd corruption.
 *   3. No Double-Close:
 *      Every opened fd generation is closed by `libc().close(fd)` AT MOST ONCE.
 *)

EXTENDS Naturals

CONSTANTS
    FDs,            \* Finite set of OS file descriptor numbers, e.g., {1, 2}
    MaxGen,         \* Generation bound for TLC model checking, e.g., 2
    MaxInflight     \* Max concurrent in-flight writes per fd, e.g., 2

VARIABLES
    osState,        \* [FDs -> {"free", "open", "closedPendingFree"}]
    gen,            \* [FDs -> 0..MaxGen]: current allocation generation of each fd
    closeCount,     \* [FDs -> 0..2]: libc().close() calls for current generation
    connState,      \* [FDs -> {"absent", "open", "closing", "closed"}]
    inflight,       \* [FDs -> 0..MaxInflight]: in-flight FFI libc().send() count
    watched,        \* SUBSET FDs: fds currently registered in `FdReactor.#watch`
    inRound,        \* BOOLEAN: `FdReactor.#inRound`
    polling,        \* BOOLEAN: `FdReactor.#polling`
    roundFds,       \* SUBSET FDs: fds snapshotted into the active poll round
    closeAfterPoll  \* SUBSET FDs: fds queued in `FdReactor.#closeAfterPoll`

vars == <<osState, gen, closeCount, connState, inflight, watched,
          inRound, polling, roundFds, closeAfterPoll>>

TypeOK ==
    /\ osState        \in [FDs -> {"free", "open"}]
    /\ gen            \in [FDs -> 0..MaxGen]
    /\ closeCount     \in [FDs -> 0..2]
    /\ connState      \in [FDs -> {"absent", "open", "closing", "closed"}]
    /\ inflight       \in [FDs -> 0..MaxInflight]
    /\ watched        \subseteq FDs
    /\ inRound        \in BOOLEAN
    /\ polling        \in BOOLEAN
    /\ roundFds       \subseteq FDs
    /\ closeAfterPoll \subseteq FDs

Init ==
    /\ osState        = [fd \in FDs |-> "free"]
    /\ gen            = [fd \in FDs |-> 0]
    /\ closeCount     = [fd \in FDs |-> 0]
    /\ connState      = [fd \in FDs |-> "absent"]
    /\ inflight       = [fd \in FDs |-> 0]
    /\ watched        = {}
    /\ inRound        = FALSE
    /\ polling        = FALSE
    /\ roundFds       = {}
    /\ closeAfterPoll = {}

(* --- Connection Accept & Registration --- *)

\* Kernel `accept()` allocates a free fd number and registers `FdConnection` in `FdReactor`.
AcceptConn(fd) ==
    /\ osState[fd] = "free"
    /\ gen[fd] < MaxGen
    /\ fd \notin closeAfterPoll
    /\ osState'    = [osState    EXCEPT ![fd] = "open"]
    /\ gen'        = [gen        EXCEPT ![fd] = @ + 1]
    /\ closeCount' = [closeCount EXCEPT ![fd] = 0]
    /\ connState'  = [connState  EXCEPT ![fd] = "open"]
    /\ inflight'   = [inflight   EXCEPT ![fd] = 0]
    /\ watched'    = watched \union {fd}
    /\ UNCHANGED <<inRound, polling, roundFds, closeAfterPoll>>

(* --- FdReactor Poll Loop (`desktop/hub-socket.ts:363-424`) --- *)

\* Start a poll round over all currently watched fds.
ReactorStartRound ==
    /\ ~inRound
    /\ watched # {}
    /\ inRound'  = TRUE
    /\ polling'  = TRUE
    /\ roundFds' = watched
    /\ UNCHANGED <<osState, gen, closeCount, connState, inflight, watched, closeAfterPoll>>

\* `await c.poll(...)` completes on the blocking thread pool; enter revent dispatch.
ReactorPollReturns ==
    /\ inRound
    /\ polling
    /\ polling' = FALSE
    /\ UNCHANGED <<osState, gen, closeCount, connState, inflight, watched, inRound, roundFds, closeAfterPoll>>

\* Dispatch EOF/HUP on `fd` during the round (`#onReady`): unwatches `fd`, keeps it open until `close()`.
ReactorDispatchEof(fd) ==
    /\ inRound
    /\ ~polling
    /\ fd \in roundFds
    /\ fd \in watched
    /\ watched' = watched \ {fd}
    /\ UNCHANGED <<osState, gen, closeCount, connState, inflight, inRound, polling, roundFds, closeAfterPoll>>

\* End of poll round (`finally` block): clear `#inRound` and execute every deferred `libc().close(fd)`.
ReactorEndRound ==
    /\ inRound
    /\ ~polling
    /\ inRound'        = FALSE
    /\ roundFds'       = {}
    /\ osState'        = [fd \in FDs |-> IF fd \in closeAfterPoll THEN "free" ELSE osState[fd]]
    /\ closeCount'     = [fd \in FDs |-> IF fd \in closeAfterPoll THEN closeCount[fd] + 1 ELSE closeCount[fd]]
    /\ closeAfterPoll' = {}
    /\ UNCHANGED <<gen, connState, inflight, watched, polling>>

(* --- FdConnection Nonblocking FFI Writes & Idempotent Close (`hub-socket.ts:520-544`) --- *)

\* Start a nonblocking FFI `libc().send()` on the thread pool (rejected once closing/closed).
StartWrite(fd) ==
    /\ connState[fd] = "open"
    /\ inflight[fd] < MaxInflight
    /\ inflight' = [inflight EXCEPT ![fd] = @ + 1]
    /\ UNCHANGED <<osState, gen, closeCount, connState, watched, inRound, polling, roundFds, closeAfterPoll>>

\* An in-flight FFI `libc().send()` completes on the thread pool.
FinishWrite(fd) ==
    /\ inflight[fd] > 0
    /\ inflight' = [inflight EXCEPT ![fd] = @ - 1]
    /\ UNCHANGED <<osState, gen, closeCount, connState, watched, inRound, polling, roundFds, closeAfterPoll>>

\* `FdConnection.close()` begins (idempotent guard: `if (this.#shutdown) return`).
ConnCloseStart(fd) ==
    /\ connState[fd] = "open"
    /\ connState' = [connState EXCEPT ![fd] = "closing"]
    /\ UNCHANGED <<osState, gen, closeCount, inflight, watched, inRound, polling, roundFds, closeAfterPoll>>

\* `await this.#inflight` has drained (`inflight[fd] = 0`); invoke `reactor.close(fd)`.
\* If `inRound`, defer `libc().close(fd)` to `closeAfterPoll`; otherwise close immediately.
ConnCloseFinalize(fd) ==
    /\ connState[fd] = "closing"
    /\ inflight[fd] = 0
    /\ connState' = [connState EXCEPT ![fd] = "closed"]
    /\ watched'   = watched \ {fd}
    /\ IF inRound THEN
          /\ closeAfterPoll' = closeAfterPoll \union {fd}
          /\ UNCHANGED <<osState, closeCount>>
       ELSE
          /\ osState'    = [osState    EXCEPT ![fd] = "free"]
          /\ closeCount' = [closeCount EXCEPT ![fd] = @ + 1]
          /\ UNCHANGED closeAfterPoll
    /\ UNCHANGED <<gen, inflight, inRound, polling, roundFds>>

Next ==
    \/ \E fd \in FDs : AcceptConn(fd)
    \/ ReactorStartRound
    \/ ReactorPollReturns
    \/ \E fd \in FDs : ReactorDispatchEof(fd)
    \/ ReactorEndRound
    \/ \E fd \in FDs : StartWrite(fd)
    \/ \E fd \in FDs : FinishWrite(fd)
    \/ \E fd \in FDs : ConnCloseStart(fd)
    \/ \E fd \in FDs : ConnCloseFinalize(fd)

Spec == Init /\ [][Next]_vars

(* --- Safety Invariants --- *)

\* 1. No Double-Close: libc().close(fd) is called AT MOST ONCE per allocated fd generation.
NoDoubleClose ==
    \A fd \in FDs : closeCount[fd] <= 1

\* 2. No Close While FFI Write In Flight: an fd with active `libc().send()` is ALWAYS open
\*    and NEVER queued for deferred close or freed for reuse.
NoCloseWhileWriteInFlight ==
    \A fd \in FDs :
        inflight[fd] > 0 =>
            /\ osState[fd] = "open"
            /\ fd \notin closeAfterPoll
            /\ closeCount[fd] = 0

\* 3. No Close / Reuse While In Active Poll Round: any fd in the current `poll()` round
\*    stays open until the round finishes dispatching all revents (no ABA fd reuse).
NoCloseWhileInPollRound ==
    \A fd \in FDs :
        (inRound /\ fd \in roundFds) =>
            /\ osState[fd] = "open"
            /\ closeCount[fd] = 0

\* 4. Every watched fd is open and not already closed.
WatchedAlwaysOpen ==
    \A fd \in watched : osState[fd] = "open" /\ closeCount[fd] = 0

\* 5. Once `connState[fd] = "closed"`, zero writes remain in flight.
ClosedHasZeroInflight ==
    \A fd \in FDs : connState[fd] = "closed" => inflight[fd] = 0

Safety ==
    /\ TypeOK
    /\ NoDoubleClose
    /\ NoCloseWhileWriteInFlight
    /\ NoCloseWhileInPollRound
    /\ WatchedAlwaysOpen
    /\ ClosedHasZeroInflight

=============================================================================
