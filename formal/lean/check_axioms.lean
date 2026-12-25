import QuttyFormal

/-!
# Axiom Audit

Prints the exact axioms used by every headline theorem in `QuttyFormal`.
`verify.sh` runs `lake env lean check_axioms.lean` and asserts that `sorryAx` never appears and
only standard Lean 4 core axioms (`propext`, `Quot.sound`, `Classical.choice`,
`Lean.ofReduceBool`, `Lean.trustCompiler`) are referenced.
-/

-- WorkspaceState Reducer Invariants (`lib/workspace/store.ts`, `groups.ts`, `freeform.ts`)
#print axioms QuttyFormal.WorkspaceState.empty_wf
#print axioms QuttyFormal.WorkspaceState.addTile_preserves_wf
#print axioms QuttyFormal.WorkspaceState.closeTile_preserves_wf
#print axioms QuttyFormal.WorkspaceState.focusTile_preserves_wf
#print axioms QuttyFormal.WorkspaceState.minimizeTile_preserves_wf
#print axioms QuttyFormal.WorkspaceState.restoreTile_preserves_wf
#print axioms QuttyFormal.WorkspaceState.toggleMaximizeTile_preserves_wf
#print axioms QuttyFormal.WorkspaceState.collapseGroup_preserves_wf
#print axioms QuttyFormal.WorkspaceState.step_preserves_wf
#print axioms QuttyFormal.WorkspaceState.stepMany_preserves_wf
#print axioms QuttyFormal.WorkspaceState.wf_maximized_disjoint_minimized
#print axioms QuttyFormal.WorkspaceState.add_unique_and_focuses
#print axioms QuttyFormal.WorkspaceState.focus_promotes_mru_and_focuses
#print axioms QuttyFormal.WorkspaceState.minimize_clears_maximized_and_hands_focus
#print axioms QuttyFormal.WorkspaceState.close_removes_everywhere

-- OwnershipBijection & Sandbox Retirement (`desktop/workspace-host.ts`, `tile-move.ts`)
#print axioms QuttyFormal.OwnershipBijection.empty_wf
#print axioms QuttyFormal.OwnershipBijection.attachWindow_preserves_wf
#print axioms QuttyFormal.OwnershipBijection.detachWindow_preserves_wf
#print axioms QuttyFormal.OwnershipBijection.spawnPty_preserves_wf
#print axioms QuttyFormal.OwnershipBijection.movePty_preserves_wf
#print axioms QuttyFormal.OwnershipBijection.removePty_preserves_wf
#print axioms QuttyFormal.OwnershipBijection.endWorkspace_preserves_wf
#print axioms QuttyFormal.OwnershipBijection.step_preserves_wf
#print axioms QuttyFormal.OwnershipBijection.stepMany_preserves_wf
#print axioms QuttyFormal.OwnershipBijection.window_bijection_unique_owner
#print axioms QuttyFormal.OwnershipBijection.pty_bijection_unique_owner
#print axioms QuttyFormal.OwnershipBijection.movePty_atomic_transfer
#print axioms QuttyFormal.OwnershipBijection.sandbox_retirement_safety
#print axioms QuttyFormal.OwnershipBijection.sandbox_retirement_termination

-- RemoteSecurity: Qutty Remote Pairing/Revocation & RMD Auth-Gate (`desktop/qutty-remote.ts`, `lib/rmd/viewer.ts`)
#print axioms QuttyFormal.RemoteSecurity.remote_wf_init
#print axioms QuttyFormal.RemoteSecurity.remoteStep_preserves_wf
#print axioms QuttyFormal.RemoteSecurity.remoteRunTrace_preserves_wf
#print axioms QuttyFormal.RemoteSecurity.single_use_at_most_one_device
#print axioms QuttyFormal.RemoteSecurity.consumed_ticket_rejects_replay
#print axioms QuttyFormal.RemoteSecurity.revoked_ticket_rejects_pair
#print axioms QuttyFormal.RemoteSecurity.revokeDevice_invalidates_immediately
#print axioms QuttyFormal.RemoteSecurity.revocation_finality_trace
#print axioms QuttyFormal.RemoteSecurity.rmd_wf_init
#print axioms QuttyFormal.RemoteSecurity.rmdStep_preserves_wf
#print axioms QuttyFormal.RemoteSecurity.rmdRunTrace_preserves_wf
#print axioms QuttyFormal.RemoteSecurity.rmd_auth_gate_safety
#print axioms QuttyFormal.RemoteSecurity.rmd_no_pre_password_leak
#print axioms QuttyFormal.RemoteSecurity.rmd_stale_epoch_cannot_mutate
#print axioms QuttyFormal.RemoteSecurity.rmd_epoch_monotonic_trace

-- RfbFraming: RFB 3.x + VeNCrypt Progress & Loop Termination (`lib/remote/rfb.ts`)
#print axioms QuttyFormal.RfbFraming.phaseMeasure_le_nine
#print axioms QuttyFormal.RfbFraming.step_cont_strict_progress
#print axioms QuttyFormal.RfbFraming.step_cont_decreases_measure
#print axioms QuttyFormal.RfbFraming.drain_terminates_bounded
#print axioms QuttyFormal.RfbFraming.drain_reaches_quiescent
#print axioms QuttyFormal.RfbFraming.error_is_absorbing
#print axioms QuttyFormal.RfbFraming.input_gated_on_ready
