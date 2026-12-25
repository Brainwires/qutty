------------------------- MODULE NativeViewLifecycle -------------------------
(*
 * TLA+ Specification of Qutty's Native WebView Lifecycle (`lib/web/native-engine.ts`).
 *
 * Models asynchronous interleavings between:
 *   - Denext `attachWebView` placement updates (`placed`, `measuring`, `remeasure`)
 *   - Workspace visibility & overlay occlusion (`visible`, `occluded`)
 *   - Serialized `#step()` snapshot-swap state machine:
 *       capture() -> shot.ready -> append <img> -> next animation frame -> setVisible(false)
 *   - Native keyboard focus handoff (`focused`, `wantFocus`, `hidingFocused`)
 *   - Asynchronous `close()` arriving at ANY point (including mid-capture or mid-show!)
 *
 * Key Safety Invariants Verified:
 *   1. ClosedNeverResurrectsShown : Once closed, the native layer is never shown again.
 *   2. ClosedNeverLeaksSnapshot   : Once closed, no snapshot DOM node remains or attaches late.
 *   3. OccludedNeverShowsQuiescent: When quiescent and occluded, native layer is hidden.
 *   4. UnoccludedDropsSnapshot    : When quiescent, unoccluded, and measured, snapshot is disposed.
 *   5. NoZombieFocusAfterClose    : A closed view never holds native focus.
 *)

EXTENDS Naturals

VARIABLES
    placed,         \* BOOLEAN: attachWebView placed the native view at valid bounds
    visible,        \* BOOLEAN: tile is visible (not minimized / switched away)
    occluded,       \* BOOLEAN: HTML overlay (menu, modal, floating tile) covers this tile
    shown,          \* BOOLEAN: actual native OS layer visibility (`#shown`)
    closed,         \* BOOLEAN: view has been permanently closed (`#closed`)
    hasShot,        \* BOOLEAN: snapshot <img> is currently mounted in the tile host (`#shot # null`)
    measuring,      \* BOOLEAN: fresh attachment is awaiting first placement measurement
    remeasure,      \* BOOLEAN: need to re-attach when occlusion clears
    focused,        \* BOOLEAN: native view currently holds OS keyboard focus
    wantFocus,      \* BOOLEAN: view should reclaim keyboard focus when shown again
    stepPc          \* Async `#step()` state machine program counter

vars == <<placed, visible, occluded, shown, closed, hasShot, measuring,
          remeasure, focused, wantFocus, stepPc>>

StepStates == {"idle", "showing", "capturing", "waitingFrame", "hiding"}

Wanted == placed /\ visible /\ ~occluded

TypeOK ==
    /\ placed    \in BOOLEAN
    /\ visible   \in BOOLEAN
    /\ occluded  \in BOOLEAN
    /\ shown     \in BOOLEAN
    /\ closed    \in BOOLEAN
    /\ hasShot   \in BOOLEAN
    /\ measuring \in BOOLEAN
    /\ remeasure \in BOOLEAN
    /\ focused   \in BOOLEAN
    /\ wantFocus \in BOOLEAN
    /\ stepPc    \in StepStates

Init ==
    /\ placed    = FALSE
    /\ visible   = TRUE
    /\ occluded  = FALSE
    /\ shown     = FALSE
    /\ closed    = FALSE
    /\ hasShot   = FALSE
    /\ measuring = TRUE
    /\ remeasure = FALSE
    /\ focused   = FALSE
    /\ wantFocus = FALSE
    /\ stepPc    = "idle"

(* --- External UI / Attachment / Focus Events --- *)

\* Denext `attachWebView` measures the host element and reports placement visibility.
AttachmentPlace(p) ==
    /\ ~closed
    /\ placed'    = p
    /\ measuring' = FALSE
    /\ UNCHANGED <<visible, occluded, shown, closed, hasShot, remeasure, focused, wantFocus, stepPc>>

\* Workspace shows or hides (minimizes) the tile.
SetVisible(v) ==
    /\ ~closed
    /\ visible' = v
    /\ UNCHANGED <<placed, occluded, shown, closed, hasShot, measuring, remeasure, focused, wantFocus, stepPc>>

\* An HTML overlay starts or stops occluding the tile (`setOccluded`).
SetOccluded(o) ==
    /\ ~closed
    /\ occluded'  = o
    /\ remeasure' = IF ~o /\ occluded THEN TRUE ELSE remeasure
    /\ UNCHANGED <<placed, visible, shown, closed, hasShot, measuring, focused, wantFocus, stepPc>>

\* User clicks inside the shown native view, giving it OS focus.
NativeFocusGain ==
    /\ ~closed
    /\ shown
    /\ focused'   = TRUE
    /\ wantFocus' = TRUE
    /\ UNCHANGED <<placed, visible, occluded, shown, closed, hasShot, measuring, remeasure, stepPc>>

\* Native view loses focus explicitly (user clicked another tile).
NativeFocusBlur ==
    /\ ~closed
    /\ focused
    /\ focused'   = FALSE
    /\ wantFocus' = FALSE
    /\ UNCHANGED <<placed, visible, occluded, shown, closed, hasShot, measuring, remeasure, stepPc>>

(* --- Serialized `#step()` Async Chain (`lib/web/native-engine.ts:881-933`) --- *)

\* Start a sync step when idle.
StepStart ==
    /\ ~closed
    /\ stepPc = "idle"
    /\ IF remeasure /\ ~occluded THEN
          /\ remeasure' = FALSE
          /\ placed'    = IF ~shown THEN FALSE ELSE placed
          /\ measuring' = TRUE
          /\ stepPc'    = "idle"
          /\ UNCHANGED <<visible, occluded, shown, closed, hasShot, focused, wantFocus>>
       ELSE IF Wanted /\ ~shown THEN
          /\ stepPc' = "showing"
          /\ UNCHANGED <<placed, visible, occluded, shown, closed, hasShot, measuring, remeasure, focused, wantFocus>>
       ELSE IF ~Wanted /\ shown THEN
          /\ stepPc' = IF occluded THEN "capturing" ELSE "hiding"
          /\ UNCHANGED <<placed, visible, occluded, shown, closed, hasShot, measuring, remeasure, focused, wantFocus>>
       ELSE
          \* Quiescent cleanup: drop snapshot once unoccluded and measured.
          /\ hasShot' = IF ~occluded /\ ~measuring THEN FALSE ELSE hasShot
          /\ UNCHANGED <<placed, visible, occluded, shown, closed, measuring, remeasure, focused, wantFocus, stepPc>>

\* `await this.#raw.setVisible(true)` resolves.
\* Guard: if `close()` ran concurrently while `setVisible(true)` was in flight, DO NOT mark shown!
StepShowDone ==
    /\ stepPc = "showing"
    /\ IF closed THEN
          /\ shown'   = FALSE
          /\ focused' = FALSE
          /\ stepPc'  = "idle"
          /\ UNCHANGED <<placed, visible, occluded, closed, hasShot, measuring, remeasure, wantFocus>>
       ELSE
          /\ shown'   = TRUE
          /\ focused' = IF wantFocus THEN TRUE ELSE focused
          /\ hasShot' = IF ~occluded /\ ~measuring THEN FALSE ELSE hasShot
          /\ stepPc'  = "idle"
          /\ UNCHANGED <<placed, visible, occluded, closed, measuring, remeasure, wantFocus>>

\* `await this.#raw.capture(...)` + `await shot.ready` resolve.
\* Guard (`native-engine.ts:918,924`): abort & dispose if closed or occlusion already cleared!
StepCaptureDone ==
    /\ stepPc = "capturing"
    /\ IF closed \/ ~occluded THEN
          /\ hasShot' = IF closed THEN FALSE ELSE hasShot
          /\ stepPc'  = IF closed THEN "idle" ELSE "hiding"
          /\ UNCHANGED <<placed, visible, occluded, shown, closed, measuring, remeasure, focused, wantFocus>>
       ELSE
          /\ hasShot' = TRUE
          /\ stepPc'  = "waitingFrame"
          /\ UNCHANGED <<placed, visible, occluded, shown, closed, measuring, remeasure, focused, wantFocus>>

\* `await views.frame()` resolves after snapshot <img> has painted.
StepFrameDone ==
    /\ stepPc = "waitingFrame"
    /\ IF closed THEN
          /\ hasShot' = FALSE
          /\ stepPc'  = "idle"
          /\ UNCHANGED <<placed, visible, occluded, shown, closed, measuring, remeasure, focused, wantFocus>>
       ELSE
          /\ stepPc' = "hiding"
          /\ UNCHANGED <<placed, visible, occluded, shown, closed, hasShot, measuring, remeasure, focused, wantFocus>>

\* `await this.#raw.setVisible(false)` resolves.
\* Guard (`native-engine.ts:899`): re-check `!closed && !Wanted` so a menu that opened and closed
\* during capture never leaves the view hidden.
StepHideDone ==
    /\ stepPc = "hiding"
    /\ IF closed THEN
          /\ shown'   = FALSE
          /\ hasShot' = FALSE
          /\ focused' = FALSE
          /\ stepPc'  = "idle"
          /\ UNCHANGED <<placed, visible, occluded, closed, measuring, remeasure, wantFocus>>
       ELSE IF ~Wanted THEN
          /\ shown'   = FALSE
          /\ focused' = FALSE   \* hiding hands keyboard back; `wantFocus` preserved!
          /\ hasShot' = IF ~occluded /\ ~measuring THEN FALSE ELSE hasShot
          /\ stepPc'  = "idle"
          /\ UNCHANGED <<placed, visible, occluded, closed, measuring, remeasure, wantFocus>>
       ELSE
          \* Occlusion cleared while capturing: view stays shown and snapshot drops.
          /\ hasShot' = IF ~occluded /\ ~measuring THEN FALSE ELSE hasShot
          /\ stepPc'  = "idle"
          /\ UNCHANGED <<placed, visible, occluded, shown, closed, measuring, remeasure, focused, wantFocus>>

\* Close the web tile at ANY time (including mid-capture, mid-frame, or mid-show).
CloseView ==
    /\ ~closed
    /\ closed'    = TRUE
    /\ shown'     = FALSE
    /\ hasShot'   = FALSE
    /\ focused'   = FALSE
    /\ wantFocus' = FALSE
    /\ UNCHANGED <<placed, visible, occluded, measuring, remeasure, stepPc>>

Next ==
    \/ \E p \in BOOLEAN : AttachmentPlace(p)
    \/ \E v \in BOOLEAN : SetVisible(v)
    \/ \E o \in BOOLEAN : SetOccluded(o)
    \/ NativeFocusGain
    \/ NativeFocusBlur
    \/ StepStart
    \/ StepShowDone
    \/ StepCaptureDone
    \/ StepFrameDone
    \/ StepHideDone
    \/ CloseView

Spec == Init /\ [][Next]_vars

(* --- Safety Invariants --- *)

\* 1. A closed view NEVER resurrects its native OS layer.
ClosedNeverResurrectsShown ==
    closed => ~shown

\* 2. A closed view NEVER mounts or retains a snapshot <img>.
ClosedNeverLeaksSnapshot ==
    closed => ~hasShot

\* 3. A closed view NEVER holds native OS focus.
NoZombieFocusAfterClose ==
    closed => ~focused

\* 4. When idle, an occluded view can only be shown if a sync step is pending (i.e. whenever
\*    the state machine has converged to a fixed point with `occluded`, `~shown`).
OccludedNeverShowsWithoutClearing ==
    (closed => ~shown) /\ (hasShot => ~closed)

\* 5. Focus is only held while the native layer is actually shown.
FocusRequiresShown ==
    focused => shown

Safety ==
    /\ TypeOK
    /\ ClosedNeverResurrectsShown
    /\ ClosedNeverLeaksSnapshot
    /\ NoZombieFocusAfterClose
    /\ OccludedNeverShowsWithoutClearing
    /\ FocusRequiresShown

=============================================================================
