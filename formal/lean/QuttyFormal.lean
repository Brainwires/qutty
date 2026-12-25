import QuttyFormal.WorkspaceState
import QuttyFormal.OwnershipBijection
import QuttyFormal.RemoteSecurity
import QuttyFormal.RfbFraming

/-!
# `QuttyFormal`: Lean 4 Formal Verification Suite for Qutty

Root module importing all four machine-checked state-machine & security verification modules
(pure Lean 4.20.0 core, zero `sorry`, zero custom axioms, zero Mathlib dependency):

- `QuttyFormal.WorkspaceState`     — Pure workspace reducer invariants (`lib/workspace/store.ts`, `groups.ts`, `freeform.ts`)
- `QuttyFormal.OwnershipBijection` — Window/PTY ownership bijections & sandbox retirement (`desktop/workspace-host.ts`, `tile-move.ts`)
- `QuttyFormal.RemoteSecurity`     — Qutty Remote single-use pairing/SAS/revocation (`desktop/qutty-remote.ts`) & RMD auth-gating (`lib/rmd/viewer.ts`)
- `QuttyFormal.RfbFraming`         — RFB 3.x + VeNCrypt wire-protocol progress & loop termination (`lib/remote/rfb.ts`)
-/
