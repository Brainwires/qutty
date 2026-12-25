-------------------------- MODULE PtyDaemonProtocol --------------------------
(*
 * TLA+ Specification of Qutty's PTY Daemon & Shell Keeper Protocol
 * (`desktop/kept-shells.ts`, `desktop/ptyd.ts`, `desktop/ptyd-client.ts`).
 *
 * Models the critical async concurrency interactions across app restarts:
 *   1. Adopt Replay-Before-Live Ordering:
 *      When a relaunched app adopts a running daemon PTY (`PtydClient.adopt`), the daemon
 *      returns its replay ring up to `replaySeq` and begins streaming live chunks `> replaySeq`.
 *      The client must deliver replay BEFORE any subsequent live chunks so terminal output
 *      never reorders or duplicates.
 *   2. Idle-Exit vs. Probe / Reconnect Race (`PtyDaemon.serve` & `idleCheck`):
 *      A sidecar health-check probe (connects and disconnects without speaking) must NEVER
 *      trigger idle exit before `startChecked` fires; and the daemon must NEVER idle-exit
 *      while any real client is connected or any shell is still running.
 *   3. Clean Exit vs. Keep-for-Next-Launch (`ShellKeeper.cleanExit` vs `keepForNextLaunch`):
 *      - `keepForNextLaunch` detaches shells with `kept = TRUE`, writes `KEPT_FILE`, and
 *        leaves them running in the daemon after the app quits.
 *      - Unkept shells receive SIGHUP when their app disconnects unexpectedly or exits
 *        without keeping them.
 *      - `cleanExit` removes `LIVE_FILE` so the next launch never misclassifies a clean quit
 *        as a crash.
 *)

EXTENDS Naturals, Sequences

CONSTANTS
    MaxSeq          \* Finite bound on output sequence numbers for TLC model checking (e.g., 4)

VARIABLES
    daemonState,    \* "running" | "stopped"
    startChecked,   \* BOOLEAN: one-shot startup idleCheck has fired
    probeConn,      \* BOOLEAN: a silent probe connection is currently open
    appConn,        \* BOOLEAN: an app PtydClient connection is open
    appSpoke,       \* BOOLEAN: the connected app sent at least one request
    everSpoke,      \* BOOLEAN: at least one non-probe client has spoken since daemon start
    shellRunning,   \* BOOLEAN: daemon holds a running PTY session
    shellKept,      \* BOOLEAN: session was explicitly detached (`kept = TRUE`)
    shellAttached,  \* BOOLEAN: current app connection is attached to the session
    daemonOutSeq,   \* 0..MaxSeq: highest output chunk emitted by the PTY in the daemon
    adoptState,     \* "none" | "attaching" | "deliveringReplay" | "live"
    replayMark,     \* 0..MaxSeq: replay boundary returned by `attach`
    liveBuf,        \* Sequence of live chunk seq numbers arrived while `deliveringReplay`
    delivered,      \* Sequence of chunk seq numbers delivered to the UI terminal
    liveFile,       \* BOOLEAN: crash-recovery `LIVE_FILE` present on disk
    keptFile,       \* BOOLEAN: intentional `KEPT_FILE` present on disk
    cleanExited     \* BOOLEAN: app completed `cleanExit()`

vars == <<daemonState, startChecked, probeConn, appConn, appSpoke, everSpoke,
          shellRunning, shellKept, shellAttached, daemonOutSeq,
          adoptState, replayMark, liveBuf, delivered,
          liveFile, keptFile, cleanExited>>

TypeOK ==
    /\ daemonState   \in {"running", "stopped"}
    /\ startChecked  \in BOOLEAN
    /\ probeConn     \in BOOLEAN
    /\ appConn       \in BOOLEAN
    /\ appSpoke      \in BOOLEAN
    /\ everSpoke     \in BOOLEAN
    /\ shellRunning  \in BOOLEAN
    /\ shellKept     \in BOOLEAN
    /\ shellAttached \in BOOLEAN
    /\ daemonOutSeq  \in 0..MaxSeq
    /\ adoptState    \in {"none", "attaching", "deliveringReplay", "live"}
    /\ replayMark    \in 0..MaxSeq
    /\ liveFile      \in BOOLEAN
    /\ keptFile      \in BOOLEAN
    /\ cleanExited   \in BOOLEAN

Init ==
    /\ daemonState   = "running"
    /\ startChecked  = FALSE
    /\ probeConn     = FALSE
    /\ appConn       = FALSE
    /\ appSpoke      = FALSE
    /\ everSpoke     = FALSE
    /\ shellRunning  = FALSE
    /\ shellKept     = FALSE
    /\ shellAttached = FALSE
    /\ daemonOutSeq  = 0
    /\ adoptState    = "none"
    /\ replayMark    = 0
    /\ liveBuf       = <<>>
    /\ delivered     = <<>>
    /\ liveFile      = FALSE
    /\ keptFile      = FALSE
    /\ cleanExited   = FALSE

(* --- Daemon Idle-Exit Helper (`#checkIdle` in `desktop/ptyd.ts`) --- *)
CanIdleExit(nextProbe, nextApp, nextRunning) ==
    ~nextProbe /\ ~nextApp /\ ~nextRunning

(* --- Probe Connection (Silent Liveness Check by Sidecar) --- *)

ProbeConnect ==
    /\ daemonState = "running"
    /\ ~probeConn
    /\ probeConn' = TRUE
    /\ UNCHANGED <<daemonState, startChecked, appConn, appSpoke, everSpoke, shellRunning, shellKept,
                   shellAttached, daemonOutSeq, adoptState, replayMark, liveBuf, delivered,
                   liveFile, keptFile, cleanExited>>

\* A silent probe disconnecting before `startChecked` NEVER triggers `#checkIdle`!
ProbeDisconnect ==
    /\ daemonState = "running"
    /\ probeConn
    /\ probeConn' = FALSE
    /\ daemonState' = IF startChecked /\ CanIdleExit(FALSE, appConn, shellRunning)
                      THEN "stopped" ELSE "running"
    /\ UNCHANGED <<startChecked, appConn, appSpoke, everSpoke, shellRunning, shellKept, shellAttached,
                   daemonOutSeq, adoptState, replayMark, liveBuf, delivered,
                   liveFile, keptFile, cleanExited>>

\* One-shot startup idle check (`PtyDaemon.idleCheck`).
StartupIdleCheck ==
    /\ daemonState = "running"
    /\ ~startChecked
    /\ startChecked' = TRUE
    /\ daemonState'  = IF CanIdleExit(probeConn, appConn, shellRunning)
                       THEN "stopped" ELSE "running"
    /\ UNCHANGED <<probeConn, appConn, appSpoke, everSpoke, shellRunning, shellKept, shellAttached,
                   daemonOutSeq, adoptState, replayMark, liveBuf, delivered,
                   liveFile, keptFile, cleanExited>>

(* --- App Connection, Spawn, Output, and Adoption --- *)

AppConnect ==
    /\ daemonState = "running"
    /\ ~appConn
    /\ appConn'     = TRUE
    /\ appSpoke'    = FALSE
    /\ cleanExited' = FALSE
    /\ UNCHANGED <<daemonState, startChecked, probeConn, everSpoke, shellRunning, shellKept,
                   shellAttached, daemonOutSeq, adoptState, replayMark, liveBuf, delivered,
                   liveFile, keptFile>>

\* App spawns a new daemon shell (`open`).
AppSpawnShell ==
    /\ daemonState = "running"
    /\ appConn
    /\ ~shellRunning
    /\ appSpoke'      = TRUE
    /\ everSpoke'     = TRUE
    /\ shellRunning'  = TRUE
    /\ shellKept'     = FALSE
    /\ shellAttached' = TRUE
    /\ daemonOutSeq'  = 0
    /\ adoptState'    = "live"
    /\ replayMark'    = 0
    /\ liveBuf'       = <<>>
    /\ delivered'     = <<>>
    /\ liveFile'      = TRUE
    /\ UNCHANGED <<daemonState, startChecked, probeConn, appConn, keptFile, cleanExited>>

\* Shell produces the next output chunk inside the daemon.
PtyEmitOutput ==
    /\ daemonState = "running"
    /\ shellRunning
    /\ daemonOutSeq < MaxSeq
    /\ LET nextSeq == daemonOutSeq + 1 IN
       /\ daemonOutSeq' = nextSeq
       /\ IF shellAttached THEN
             IF adoptState = "live" THEN
                /\ delivered' = Append(delivered, nextSeq)
                /\ liveBuf'   = liveBuf
             ELSE IF adoptState = "deliveringReplay" THEN
                /\ liveBuf'   = Append(liveBuf, nextSeq)
                /\ delivered' = delivered
             ELSE
                /\ UNCHANGED <<liveBuf, delivered>>
          ELSE
             /\ UNCHANGED <<liveBuf, delivered>>
    /\ UNCHANGED <<daemonState, startChecked, probeConn, appConn, appSpoke, everSpoke,
                   shellRunning, shellKept, shellAttached, adoptState, replayMark,
                   liveFile, keptFile, cleanExited>>

\* Relaunched app starts adopting a kept shell (`PtydClient.adopt` -> `attach`).
AppBeginAdopt ==
    /\ daemonState = "running"
    /\ appConn
    /\ shellRunning
    /\ ~shellAttached
    /\ adoptState = "none"
    /\ appSpoke'      = TRUE
    /\ everSpoke'     = TRUE
    /\ shellAttached' = TRUE
    /\ shellKept'     = FALSE
    /\ replayMark'    = daemonOutSeq
    /\ adoptState'    = "deliveringReplay"
    /\ liveBuf'       = <<>>
    /\ delivered'     = <<>>
    /\ liveFile'      = TRUE
    /\ UNCHANGED <<daemonState, startChecked, probeConn, appConn, shellRunning,
                   daemonOutSeq, keptFile, cleanExited>>

\* Client delivers the replay snapshot (`1..replayMark`) first, then drains `liveBuf`, then goes live.
AppDeliverReplay ==
    /\ adoptState = "deliveringReplay"
    /\ LET replaySeq == [i \in 1..replayMark |-> i] IN
       /\ delivered'  = replaySeq \o liveBuf
       /\ liveBuf'    = <<>>
       /\ adoptState' = "live"
    /\ UNCHANGED <<daemonState, startChecked, probeConn, appConn, appSpoke, everSpoke,
                   shellRunning, shellKept, shellAttached, daemonOutSeq, replayMark,
                   liveFile, keptFile, cleanExited>>

(* --- Quit Modes: Keep-For-Next-Launch vs Clean Exit vs Crash --- *)

\* User chooses "Keep Shells Running": mark shell kept, detach, write `KEPT_FILE`, remove `LIVE_FILE`.
AppKeepAndQuit ==
    /\ daemonState = "running"
    /\ appConn
    /\ shellRunning
    /\ shellAttached
    /\ appConn'       = FALSE
    /\ appSpoke'      = FALSE
    /\ shellKept'     = TRUE
    /\ shellAttached' = FALSE
    /\ adoptState'    = "none"
    /\ liveBuf'       = <<>>
    /\ liveFile'      = FALSE
    /\ keptFile'      = TRUE
    /\ cleanExited'   = TRUE
    /\ UNCHANGED <<daemonState, startChecked, probeConn, everSpoke, shellRunning, daemonOutSeq,
                   replayMark, delivered>>

\* User chooses "End Shells" (clean exit): shell is NOT kept, so disconnect SIGHUPs it and
\* removes `LIVE_FILE`.
AppCleanExitEndShells ==
    /\ daemonState = "running"
    /\ appConn
    /\ LET nextRunning == IF shellRunning /\ ~shellKept THEN FALSE ELSE shellRunning IN
       /\ appConn'       = FALSE
       /\ appSpoke'      = FALSE
       /\ shellRunning'  = nextRunning
       /\ shellAttached' = FALSE
       /\ adoptState'    = "none"
       /\ liveBuf'       = <<>>
       /\ liveFile'      = FALSE
       /\ cleanExited'   = TRUE
       /\ daemonState'   = IF (appSpoke \/ startChecked) /\ CanIdleExit(probeConn, FALSE, nextRunning)
                           THEN "stopped" ELSE "running"
    /\ UNCHANGED <<startChecked, probeConn, everSpoke, shellKept, daemonOutSeq, replayMark,
                   delivered, keptFile>>

\* Shell exits naturally inside the daemon while detached or attached.
PtyNaturalExit ==
    /\ daemonState = "running"
    /\ shellRunning
    /\ shellRunning'  = FALSE
    /\ shellAttached' = FALSE
    /\ shellKept'     = FALSE
    /\ daemonState'   = IF CanIdleExit(probeConn, appConn, FALSE)
                        THEN "stopped" ELSE "running"
    /\ UNCHANGED <<startChecked, probeConn, appConn, appSpoke, everSpoke, daemonOutSeq,
                   adoptState, replayMark, liveBuf, delivered,
                   liveFile, keptFile, cleanExited>>

Next ==
    \/ ProbeConnect
    \/ ProbeDisconnect
    \/ StartupIdleCheck
    \/ AppConnect
    \/ AppSpawnShell
    \/ PtyEmitOutput
    \/ AppBeginAdopt
    \/ AppDeliverReplay
    \/ AppKeepAndQuit
    \/ AppCleanExitEndShells
    \/ PtyNaturalExit

Spec == Init /\ [][Next]_vars

(* --- Safety Invariants --- *)

\* 1. Strict Replay-Before-Live Ordering: every chunk delivered to the terminal UI is strictly
\*    increasing (no live chunk ever arrives ahead of replay, and no chunk is duplicated).
ReplayBeforeLiveOrder ==
    \A i \in 1..Len(delivered) :
        \A j \in 1..Len(delivered) :
            i < j => delivered[i] < delivered[j]

\* 2. No Premature Idle Exit on Probes: before `startChecked`, a probe disconnect NEVER stops
\*    the daemon while no app has ever spoken.
NoPrematureProbeIdleExit ==
    (~startChecked /\ ~everSpoke) => daemonState = "running"

\* 3. Daemon NEVER stops while a client is connected or a shell is still running.
NoIdleExitWhileActive ==
    daemonState = "stopped" => (~probeConn /\ ~appConn /\ ~shellRunning)

\* 4. Clean exit ALWAYS clears `LIVE_FILE` so next launch never mistakes it for a crash.
CleanExitClearsLiveFile ==
    (cleanExited /\ ~appConn) => ~liveFile

\* 5. A shell kept for next launch stays alive after its app detaches.
KeptShellRequiresRunningDaemon ==
    shellKept => (shellRunning /\ daemonState = "running")

Safety ==
    /\ TypeOK
    /\ ReplayBeforeLiveOrder
    /\ NoPrematureProbeIdleExit
    /\ NoIdleExitWhileActive
    /\ CleanExitClearsLiveFile
    /\ KeptShellRequiresRunningDaemon

=============================================================================
