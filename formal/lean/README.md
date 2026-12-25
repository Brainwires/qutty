# Qutty Lean 4 Formal Verification (`formal/lean/`)

Machine-checked **Lean 4.20.0** proofs (**0 `sorry`**, **0 custom axioms**, **0
Mathlib dependency**) of Qutty's core workspace reducer, multi-window PTY
ownership & sandbox retirement, remote pairing / ReachMyDevice authentication
security, and RFB wire-protocol framing termination.

## Verified Modules & Headline Theorems (51 Headline Theorems)

| Qutty Source Files                                   | Lean Module                                                                  | Count | Key Machine-Checked Invariants & Theorems                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------------------------------------- | ---------------------------------------------------------------------------- | ----: | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `lib/workspace/store.ts`, `groups.ts`, `freeform.ts` | [`QuttyFormal/WorkspaceState.lean`](QuttyFormal/WorkspaceState.lean)         |    15 | `empty_wf`, `addTile_preserves_wf`, `closeTile_preserves_wf`, `focusTile_preserves_wf`, `minimizeTile_preserves_wf`, `restoreTile_preserves_wf`, `toggleMaximizeTile_preserves_wf`, `collapseGroup_preserves_wf`, `step_preserves_wf`, `stepMany_preserves_wf` (inductive preservation of unique tile/group IDs, MRU permutation & `ShownBeforeMinimized` partition, `order` permutation, `focusedId = firstShown`, `freeform.maximized` disjoint from minimized, `freeform.z` top equals `focusedId`, and collapsed-group consistency); `wf_maximized_disjoint_minimized`, `add_unique_and_focuses`, `focus_promotes_mru_and_focuses`, `minimize_clears_maximized_and_hands_focus`, `close_removes_everywhere`                                                                          |
| `desktop/workspace-host.ts`, `desktop/tile-move.ts`  | [`QuttyFormal/OwnershipBijection.lean`](QuttyFormal/OwnershipBijection.lean) |    14 | `empty_wf`, `attachWindow_preserves_wf`, `detachWindow_preserves_wf`, `spawnPty_preserves_wf`, `movePty_preserves_wf`, `removePty_preserves_wf`, `endWorkspace_preserves_wf`, `step_preserves_wf`, `stepMany_preserves_wf`; `window_bijection_unique_owner` (`byWindow ↔ wsWindow`), `pty_bijection_unique_owner` (`ptyOwner ↔ wsPtys`), `movePty_atomic_transfer` (atomic cross-window handoff preserving sandbox `origin`), `sandbox_retirement_safety` (container never retired while any live PTY has that `origin`), `sandbox_retirement_termination` (removing emigrated PTYs completes retirement with zero leaked `origin` entries)                                                                                                                                              |
| `desktop/qutty-remote.ts`, `lib/rmd/viewer.ts`       | [`QuttyFormal/RemoteSecurity.lean`](QuttyFormal/RemoteSecurity.lean)         |    15 | **Qutty Remote**: `remote_wf_init`, `remoteStep_preserves_wf`, `remoteRunTrace_preserves_wf`, `single_use_at_most_one_device` (each pairing ticket authorizes at most 1 device across arbitrary interleaved pairing/SAS/failure/revocation traces, ruling out TOCTOU double-use), `consumed_ticket_rejects_replay`, `revoked_ticket_rejects_pair`, `revokeDevice_invalidates_immediately`, `revocation_finality_trace` (revoked device ID can never authenticate again across any future trace). **ReachMyDevice**: `rmd_wf_init`, `rmdStep_preserves_wf`, `rmdRunTrace_preserves_wf`, `rmd_auth_gate_safety`, `rmd_no_pre_password_leak` (zero input/file/clipboard actions accepted in any phase other than `Connected`), `rmd_stale_epoch_cannot_mutate`, `rmd_epoch_monotonic_trace` |
| `lib/remote/rfb.ts`                                  | [`QuttyFormal/RfbFraming.lean`](QuttyFormal/RfbFraming.lean)                 |     7 | Disjoint phase-payload union (`RfbPhase` + `FbUpdateState`); `phaseMeasure_le_nine`, `step_cont_strict_progress` (every continuing step strictly shrinks buffered bytes OR strictly decreases `phaseMeasure`), `step_cont_decreases_measure` (`progressMeasure := buf.length * 10 + phaseMeasure`), total well-founded `drain` loop without fuel hacks, `drain_terminates_bounded` (unconditional termination on any finite input byte stream, ruling out parser infinite-loop DoS), `drain_reaches_quiescent`, `error_is_absorbing`, `input_gated_on_ready`                                                                                                                                                                                                                             |

## Running Locally

Install [elan](https://github.com/leanprover/elan) (`lean-toolchain` pins
`leanprover/lean4:v4.20.0`), then run:

```bash
./formal/lean/verify.sh
```

`verify.sh` enforces four strict gates:

1. Rejects any `axiom` declaration in `QuttyFormal/` or `QuttyFormal.lean`.
2. Builds all Lean 4 modules with `lake build`.
3. Runs `lake env lean check_axioms.lean` across every headline theorem.
4. Fails if `sorryAx`, any `unknown` identifier, or any non-standard axiom
   outside Lean 4's core trusted set (`propext`, `Quot.sound`,
   `Classical.choice`, `Lean.ofReduceBool`, `Lean.trustCompiler`) appears.
