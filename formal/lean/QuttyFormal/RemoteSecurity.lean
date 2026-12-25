/-!
# Formal Verification of Qutty Remote & ReachMyDevice Security State Machines

Machine-checked Lean 4 proofs (zero `sorry`, zero custom axioms) of the two authentication &
authorization security kernels in Qutty:

1. **Qutty Remote Single-Use Pairing, SAS Confirmation & Revocation (`desktop/qutty-remote.ts`)**:
   - Models the exact ticket lifecycle (`unminted → available → consumed devId | revoked`),
     brute-force failure lockout (`MAX_PAIR_FAILURES = 5`), optional desktop SAS confirmation
     (`pending → approved | rejected`), device registration, bearer session issuance, and device
     revocation.
   - **Single-Use Ticket Safety (`single_use_at_most_one_device`)**: across arbitrary interleaved
     traces of ticket minting, pairing requests, failures, SAS approvals/rejections, and
     revocations, any pairing ticket authorizes **at most 1 device** (ruling out TOCTOU double-use).
   - **Ticket Replay Impossibility (`consumed_ticket_rejects_replay`, `revoked_ticket_rejects_pair`)**:
     once a ticket is consumed or rate-limit revoked, no subsequent pairing request with that
     ticket can succeed or issue a session.
   - **Revocation Finality (`revokeDevice_invalidates_immediately`, `revocation_finality_trace`)**:
     once a device is revoked, every existing session for it fails authentication immediately, and
     no subsequent request can authenticate as that device across any future trace without
     re-pairing under a fresh device identity.

2. **ReachMyDevice (RMD) Auth-Gate & Session Epoch Safety (`lib/rmd/viewer.ts`)**:
   - Models the exact connection phase progression:
     `connecting → verifyingHost → awaitingPassword → connected → disconnected | refused`,
     with monotonic session epochs guarding asynchronous WebSocket/WebRTC callbacks.
   - **RMD Auth-Gate Safety (`rmd_auth_gate_safety`)**: an input/file/clipboard action is accepted
     ONLY when `phase = .connected`, `hostVerified = true`, `passwordAccepted = true`, and the
     event's epoch matches the live session epoch.
   - **No Pre-Password Leak (`rmd_no_pre_password_leak`)**: in ANY phase other than `.connected`
     (including `.awaitingPassword` after Ed25519 host verification has already passed!), **zero**
     mouse/keyboard/file/clipboard actions are accepted.
   - **Stale Epoch Isolation (`rmd_stale_epoch_cannot_mutate`, `rmd_epoch_monotonic_trace`)**: an
     async callback or action from an older session epoch can NEVER mutate a newer session epoch.
-/

namespace QuttyFormal.RemoteSecurity

/-! ## Part 1: Qutty Remote Single-Use Pairing, SAS & Revocation (`desktop/qutty-remote.ts`) -/

/-- Maximum failed pairing attempts before a ticket is automatically revoked (`MAX_PAIR_FAILURES`). -/
def MAX_PAIR_FAILURES : Nat := 5

/-- Lifecycle status of a pairing ticket. -/
inductive TicketStatus where
  | unminted
  | available (expiresAt : Nat) (fails : Nat)
  | consumed (claimedBy : Nat)
  | revoked
  deriving DecidableEq, Repr

/-- Status of a device awaiting desktop SAS confirmation. -/
inductive PendingStatus where
  | pending
  | approved
  | rejected
  deriving DecidableEq, Repr

/-- A paired remote device (`PairedDevice` in `lib/remote/protocol.ts`). -/
structure PairedDevice where
  id       : Nat
  ticketId : Nat
  revoked  : Bool
  deriving DecidableEq, Repr

/-- A device awaiting desktop SAS confirmation (`PendingDeviceRecord` in `desktop/qutty-remote.ts`). -/
structure PendingDevice where
  id       : Nat
  ticketId : Nat
  status   : PendingStatus
  deriving DecidableEq, Repr

/-- An issued bearer session token (`IssuedSession` in `desktop/qutty-remote.ts`). -/
structure IssuedSession where
  token    : Nat
  deviceId : Nat
  deriving DecidableEq, Repr

/-- State of `QuttyRemoteHost`. -/
structure RemoteHostState where
  requireSas   : Bool
  tickets      : Nat → TicketStatus
  nextTicketId : Nat
  nextDeviceId : Nat
  nextToken    : Nat
  devices      : List PairedDevice
  pending      : List PendingDevice
  sessions     : List IssuedSession

/-- Events / actions on `QuttyRemoteHost`. -/
inductive RemoteAction where
  | mintTicket (expiresAt : Nat)
  | pairRequest (ticketId : Nat) (now : Nat) (sigOk : Bool)
  | confirmPending (deviceId : Nat)
  | rejectPending (deviceId : Nat)
  | revokeDevice (deviceId : Nat)
  deriving DecidableEq, Repr

/-- Initial empty remote host state. -/
def RemoteHostState.init (requireSas : Bool) : RemoteHostState :=
  { requireSas   := requireSas
  , tickets      := fun _ => .unminted
  , nextTicketId := 1
  , nextDeviceId := 1
  , nextToken    := 1
  , devices      := []
  , pending      := []
  , sessions     := [] }

/-- Mint a fresh single-use pairing ticket (`createPairingTicket`). -/
def mintTicket (st : RemoteHostState) (expiresAt : Nat) : RemoteHostState :=
  let tid := st.nextTicketId
  { st with
    tickets      := fun t => if t == tid then .available expiresAt 0 else st.tickets t
    nextTicketId := tid + 1 }

/-- Record a failed pairing attempt on ticket `tid`, revoking it at `MAX_PAIR_FAILURES`. -/
def recordPairFailure (st : RemoteHostState) (tid : Nat) : RemoteHostState :=
  match st.tickets tid with
  | .available exp fails =>
      let nextStatus :=
        if fails + 1 ≥ MAX_PAIR_FAILURES then TicketStatus.revoked
        else TicketStatus.available exp (fails + 1)
      { st with tickets := fun t => if t == tid then nextStatus else st.tickets t }
  | _ => st

/-- Handle a pairing request (`POST /api/remote/pair`).
    Atomically transitions `tickets tid` from `.available` → `.consumed devId` BEFORE issuing any
    pending SAS record or active session token (eliminating TOCTOU races). -/
def pairRequest (st : RemoteHostState) (tid now : Nat) (sigOk : Bool) : RemoteHostState :=
  match st.tickets tid with
  | .available exp _ =>
      if now < exp && sigOk then
        let devId := st.nextDeviceId
        let tickets' := fun t => if t == tid then TicketStatus.consumed devId else st.tickets t
        if st.requireSas then
          let pend : PendingDevice := { id := devId, ticketId := tid, status := .pending }
          { st with
            tickets      := tickets'
            nextDeviceId := devId + 1
            pending      := pend :: st.pending }
        else
          let dev : PairedDevice := { id := devId, ticketId := tid, revoked := false }
          let tok := st.nextToken
          let sess : IssuedSession := { token := tok, deviceId := devId }
          { st with
            tickets      := tickets'
            nextDeviceId := devId + 1
            nextToken    := tok + 1
            devices      := dev :: st.devices
            sessions     := sess :: st.sessions }
      else
        recordPairFailure st tid
  | _ => st

/-- Approve a pending SAS-verified device on the desktop (`confirmPendingDevice`). -/
def confirmPending (st : RemoteHostState) (devId : Nat) : RemoteHostState :=
  match st.pending.find? (fun p => p.id == devId && p.status == .pending) with
  | none => st
  | some rec =>
      let dev : PairedDevice := { id := rec.id, ticketId := rec.ticketId, revoked := false }
      let tok := st.nextToken
      let sess : IssuedSession := { token := tok, deviceId := rec.id }
      let pending' := st.pending.map (fun p =>
        if p.id == devId && p.status == .pending then { p with status := .approved } else p)
      { st with
        nextToken := tok + 1
        devices   := dev :: st.devices
        pending   := pending'
        sessions  := sess :: st.sessions }

/-- Reject a pending pairing request on the desktop (`rejectPendingDevice`). -/
def rejectPending (st : RemoteHostState) (devId : Nat) : RemoteHostState :=
  let pending' := st.pending.map (fun p =>
    if p.id == devId && p.status == .pending then { p with status := .rejected } else p)
  { st with pending := pending' }

/-- Revoke device `devId` and purge all its active sessions (`revokeDevice`). -/
def revokeDevice (st : RemoteHostState) (devId : Nat) : RemoteHostState :=
  { st with
    devices  := st.devices.map (fun d => if d.id == devId then { d with revoked := true } else d)
    pending  := st.pending.map (fun p => if p.id == devId && p.status == .pending then { p with status := .rejected } else p)
    sessions := st.sessions.filter (fun s => s.deviceId != devId) }

/-- Authenticate a bearer token (`#authDevice` in `desktop/qutty-remote.ts`): returns the owning
    device ID iff a session holds `tok` AND that device exists and is not revoked. -/
def authenticate (st : RemoteHostState) (tok : Nat) : Option Nat :=
  match st.sessions.find? (fun s => s.token == tok) with
  | none => none
  | some s =>
      match st.devices.find? (fun d => d.id == s.deviceId && !d.revoked) with
      | some d => some d.id
      | none   => none

/-- Single-step remote host transition. -/
def remoteStep (st : RemoteHostState) : RemoteAction → RemoteHostState
  | .mintTicket exp           => mintTicket st exp
  | .pairRequest tid now sig  => pairRequest st tid now sig
  | .confirmPending devId     => confirmPending st devId
  | .rejectPending devId      => rejectPending st devId
  | .revokeDevice devId       => revokeDevice st devId

/-- Run an arbitrary trace of remote host actions. -/
def remoteRunTrace (st : RemoteHostState) (acts : List RemoteAction) : RemoteHostState :=
  acts.foldl remoteStep st

/-- Security invariant bundle for `RemoteHostState`. -/
structure RemoteHostState.WF (st : RemoteHostState) : Prop where
  freshTickets   : ∀ tid, tid ≥ st.nextTicketId → st.tickets tid = .unminted
  devTicketCons  : ∀ d ∈ st.devices, st.tickets d.ticketId = .consumed d.id
  pendTicketCons : ∀ p ∈ st.pending, st.tickets p.ticketId = .consumed p.id
  devIdLtNext    : ∀ d ∈ st.devices, d.id < st.nextDeviceId
  pendIdLtNext   : ∀ p ∈ st.pending, p.id < st.nextDeviceId
  devIdsNodup    : (st.devices.map PairedDevice.id).Nodup
  pendIdsNodup   : (st.pending.map PendingDevice.id).Nodup
  pendDisjDev    : ∀ p ∈ st.pending, p.status = .pending → ∀ d ∈ st.devices, p.id ≠ d.id
  sessValid      : ∀ s ∈ st.sessions, ∃ d ∈ st.devices, d.id = s.deviceId ∧ d.revoked = false

private theorem nodup_map_id_preserved {α : Type} (getId : α → Nat) (f : α → α)
    (hf : ∀ x, getId (f x) = getId x) :
    ∀ xs : List α, (xs.map getId).Nodup → ((xs.map f).map getId).Nodup := by
  intro xs h
  have heq : (xs.map f).map getId = xs.map getId := by
    clear h
    induction xs with
    | nil => rfl
    | cons hd tl ih => simp only [List.map_cons, hf hd, ih]
  rw [heq]; exact h

/-- **Theorem 1**: Initial `RemoteHostState` is well-formed. -/
theorem remote_wf_init (requireSas : Bool) : (RemoteHostState.init requireSas).WF := by
  refine ⟨?_, ?_, ?_, ?_, ?_, List.nodup_nil, List.nodup_nil, ?_, ?_⟩
  · intro _ _; rfl
  · intro _ h; cases h
  · intro _ h; cases h
  · intro _ h; cases h
  · intro _ h; cases h
  · intro _ h; cases h
  · intro _ h; cases h

/-- **Theorem 2**: Every `RemoteAction` preserves `RemoteHostState.WF`. -/
theorem remoteStep_preserves_wf (st : RemoteHostState) (h : st.WF) (act : RemoteAction) :
    (remoteStep st act).WF := by
  cases act with
  | mintTicket exp =>
      dsimp only [remoteStep, mintTicket]
      refine ⟨?_, ?_, ?_, h.devIdLtNext, h.pendIdLtNext, h.devIdsNodup, h.pendIdsNodup, h.pendDisjDev, h.sessValid⟩
      · intro tid hge
        dsimp only at hge ⊢
        have hne : tid ≠ st.nextTicketId := by omega
        simp only [beq_false_of_ne hne, Bool.false_eq_true, ↓reduceIte]
        exact h.freshTickets tid (by omega)
      · intro d hd
        have hcons := h.devTicketCons d hd
        have hne : d.ticketId ≠ st.nextTicketId := by
          intro heq; rw [heq, h.freshTickets st.nextTicketId (Nat.le_refl _)] at hcons; cases hcons
        simp [beq_false_of_ne hne, hcons]
      · intro p hp
        have hcons := h.pendTicketCons p hp
        have hne : p.ticketId ≠ st.nextTicketId := by
          intro heq; rw [heq, h.freshTickets st.nextTicketId (Nat.le_refl _)] at hcons; cases hcons
        simp [beq_false_of_ne hne, hcons]
  | pairRequest tid now sigOk =>
      dsimp only [remoteStep, pairRequest]
      cases htick : st.tickets tid with
      | unminted => exact h
      | consumed _ => exact h
      | revoked => exact h
      | available exp fails =>
          dsimp only
          by_cases hok : now < exp && sigOk
          · simp only [hok, ↓reduceIte]
            have htidLt : tid < st.nextTicketId := by
              cases Nat.lt_or_ge tid st.nextTicketId with
              | inl hlt => exact hlt
              | inr hge => rw [h.freshTickets tid hge] at htick; cases htick
            have hfreshDev : ∀ d ∈ st.devices, d.id ≠ st.nextDeviceId := by
              intro d hd heq; have hlt := h.devIdLtNext d hd; omega
            have hfreshPend : ∀ p ∈ st.pending, p.id ≠ st.nextDeviceId := by
              intro p hp heq; have hlt := h.pendIdLtNext p hp; omega
            cases hreq : st.requireSas
            · -- Direct pairing (requireSas = false)
              simp only [Bool.false_eq_true, ↓reduceIte]
              refine ⟨?_, ?_, ?_, ?_, ?_, ?_, h.pendIdsNodup, ?_, ?_⟩
              · intro t hge
                dsimp only at hge ⊢
                have hne : t ≠ tid := by omega
                simp [beq_false_of_ne hne, h.freshTickets t hge]
              · intro d hd
                simp only [List.mem_cons] at hd
                rcases hd with rfl | hdOld
                · simp
                · have hcons := h.devTicketCons d hdOld
                  have hne : d.ticketId ≠ tid := by
                    intro heq; rw [heq, htick] at hcons; cases hcons
                  simp [beq_false_of_ne hne, hcons]
              · intro p hp
                have hcons := h.pendTicketCons p hp
                have hne : p.ticketId ≠ tid := by
                  intro heq; rw [heq, htick] at hcons; cases hcons
                simp [beq_false_of_ne hne, hcons]
              · intro d hd
                dsimp only at hd ⊢
                simp only [List.mem_cons] at hd
                rcases hd with rfl | hdOld
                · dsimp only; omega
                · have := h.devIdLtNext d hdOld; omega
              · intro p hp; dsimp only at hp ⊢; have := h.pendIdLtNext p hp; omega
              · simp only [List.map_cons, List.nodup_cons]
                refine ⟨?_, h.devIdsNodup⟩
                intro hm
                rcases List.mem_map.mp hm with ⟨d, hd, hEq⟩
                exact hfreshDev d hd hEq
              · intro p hp hst d hd
                simp only [List.mem_cons] at hd
                rcases hd with rfl | hdOld
                · exact hfreshPend p hp
                · exact h.pendDisjDev p hp hst d hdOld
              · intro s hs
                simp only [List.mem_cons] at hs
                rcases hs with rfl | hsOld
                · exact ⟨{ id := st.nextDeviceId, ticketId := tid, revoked := false }, List.mem_cons_self .., rfl, rfl⟩
                · rcases h.sessValid s hsOld with ⟨d, hd, h1, h2⟩
                  exact ⟨d, List.mem_cons_of_mem _ hd, h1, h2⟩
            · -- Pending SAS confirmation (requireSas = true)
              simp only [↓reduceIte]
              refine ⟨?_, ?_, ?_, ?_, ?_, h.devIdsNodup, ?_, ?_, h.sessValid⟩
              · intro t hge
                dsimp only at hge ⊢
                have hne : t ≠ tid := by omega
                simp [beq_false_of_ne hne, h.freshTickets t hge]
              · intro d hd
                have hcons := h.devTicketCons d hd
                have hne : d.ticketId ≠ tid := by
                  intro heq; rw [heq, htick] at hcons; cases hcons
                simp [beq_false_of_ne hne, hcons]
              · intro p hp
                simp only [List.mem_cons] at hp
                rcases hp with rfl | hpOld
                · simp
                · have hcons := h.pendTicketCons p hpOld
                  have hne : p.ticketId ≠ tid := by
                    intro heq; rw [heq, htick] at hcons; cases hcons
                  simp [beq_false_of_ne hne, hcons]
              · intro d hd; dsimp only at hd ⊢; have := h.devIdLtNext d hd; omega
              · intro p hp
                dsimp only at hp ⊢
                simp only [List.mem_cons] at hp
                rcases hp with rfl | hpOld
                · dsimp only; omega
                · have := h.pendIdLtNext p hpOld; omega
              · simp only [List.map_cons, List.nodup_cons]
                refine ⟨?_, h.pendIdsNodup⟩
                intro hm
                rcases List.mem_map.mp hm with ⟨p, hp, hEq⟩
                exact hfreshPend p hp hEq
              · intro p hp hst d hd
                simp only [List.mem_cons] at hp
                rcases hp with rfl | hpOld
                · exact (hfreshDev d hd).symm
                · exact h.pendDisjDev p hpOld hst d hd
          · -- Pair failure
            simp only [hok, Bool.false_eq_true, ↓reduceIte]
            unfold recordPairFailure
            rw [htick]
            have htidLt : tid < st.nextTicketId := by
              cases Nat.lt_or_ge tid st.nextTicketId with
              | inl hlt => exact hlt
              | inr hge => rw [h.freshTickets tid hge] at htick; cases htick
            refine ⟨?_, ?_, ?_, h.devIdLtNext, h.pendIdLtNext, h.devIdsNodup, h.pendIdsNodup, h.pendDisjDev, h.sessValid⟩
            · intro t hge
              dsimp only at hge ⊢
              have hne : t ≠ tid := by omega
              simp [beq_false_of_ne hne, h.freshTickets t hge]
            · intro d hd
              have hcons := h.devTicketCons d hd
              have hne : d.ticketId ≠ tid := by
                intro heq; rw [heq, htick] at hcons; cases hcons
              simp [beq_false_of_ne hne, hcons]
            · intro p hp
              have hcons := h.pendTicketCons p hp
              have hne : p.ticketId ≠ tid := by
                intro heq; rw [heq, htick] at hcons; cases hcons
              simp [beq_false_of_ne hne, hcons]
  | confirmPending devId =>
      dsimp only [remoteStep, confirmPending]
      cases hfind : st.pending.find? (fun p => p.id == devId && p.status == .pending) with
      | none => exact h
      | some rec =>
          dsimp only
          have hrecMem := List.mem_of_find?_eq_some hfind
          have hrecPred := List.find?_some hfind
          have ⟨hrecIdEq, hrecStEq⟩ := Bool.and_eq_true_iff.mp hrecPred
          have hrecId : rec.id = devId := beq_iff_eq.mp hrecIdEq
          have hrecSt : rec.status = .pending := beq_iff_eq.mp hrecStEq
          refine ⟨h.freshTickets, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
          · intro d hd
            simp only [List.mem_cons] at hd
            rcases hd with rfl | hdOld
            · exact h.pendTicketCons rec hrecMem
            · exact h.devTicketCons d hdOld
          · intro p hp
            simp only [List.mem_map] at hp
            rcases hp with ⟨p0, hp0, rfl⟩
            by_cases hc : p0.id == devId && p0.status == .pending <;> simp [hc, h.pendTicketCons p0 hp0]
          · intro d hd
            simp only [List.mem_cons] at hd
            rcases hd with rfl | hdOld
            · exact h.pendIdLtNext rec hrecMem
            · exact h.devIdLtNext d hdOld
          · intro p hp
            simp only [List.mem_map] at hp
            rcases hp with ⟨p0, hp0, rfl⟩
            by_cases hc : p0.id == devId && p0.status == .pending <;> simp [hc, h.pendIdLtNext p0 hp0]
          · simp only [List.map_cons, List.nodup_cons]
            refine ⟨?_, h.devIdsNodup⟩
            intro hm
            rcases List.mem_map.mp hm with ⟨d, hd, hEq⟩
            exact h.pendDisjDev rec hrecMem hrecSt d hd hEq.symm
          · apply nodup_map_id_preserved PendingDevice.id _ _ st.pending h.pendIdsNodup
            intro p0
            by_cases hc : p0.id == devId && p0.status == .pending <;> simp [hc]
          · intro p hp hpSt d hd
            simp only [List.mem_map] at hp
            rcases hp with ⟨p0, hp0, rfl⟩
            by_cases hc : p0.id == devId && p0.status == .pending
            · simp [hc] at hpSt
            · simp only [hc, Bool.false_eq_true, ↓reduceIte] at hpSt ⊢
              simp only [List.mem_cons] at hd
              rcases hd with rfl | hdOld
              · intro heq
                have hpid : p0.id = devId := heq.trans hrecId
                have : (p0.id == devId && p0.status == .pending) = true := by
                  simp [hpid, hpSt]
                exact hc this
              · exact h.pendDisjDev p0 hp0 hpSt d hdOld
          · intro s hs
            simp only [List.mem_cons] at hs
            rcases hs with rfl | hsOld
            · exact ⟨{ id := rec.id, ticketId := rec.ticketId, revoked := false }, List.mem_cons_self .., rfl, rfl⟩
            · rcases h.sessValid s hsOld with ⟨d, hd, h1, h2⟩
              exact ⟨d, List.mem_cons_of_mem _ hd, h1, h2⟩
  | rejectPending devId =>
      dsimp only [remoteStep, rejectPending]
      refine ⟨h.freshTickets, h.devTicketCons, ?_, h.devIdLtNext, ?_, h.devIdsNodup, ?_, ?_, h.sessValid⟩
      · intro p hp
        simp only [List.mem_map] at hp
        rcases hp with ⟨p0, hp0, rfl⟩
        by_cases hc : p0.id == devId && p0.status == .pending <;> simp [hc, h.pendTicketCons p0 hp0]
      · intro p hp
        simp only [List.mem_map] at hp
        rcases hp with ⟨p0, hp0, rfl⟩
        by_cases hc : p0.id == devId && p0.status == .pending <;> simp [hc, h.pendIdLtNext p0 hp0]
      · apply nodup_map_id_preserved PendingDevice.id _ _ st.pending h.pendIdsNodup
        intro p0; by_cases hc : p0.id == devId && p0.status == .pending <;> simp [hc]
      · intro p hp hpSt d hd
        simp only [List.mem_map] at hp
        rcases hp with ⟨p0, hp0, rfl⟩
        by_cases hc : p0.id == devId && p0.status == .pending
        · simp [hc] at hpSt
        · simp only [hc, Bool.false_eq_true, ↓reduceIte] at hpSt ⊢
          exact h.pendDisjDev p0 hp0 hpSt d hd
  | revokeDevice devId =>
      dsimp only [remoteStep, revokeDevice]
      refine ⟨h.freshTickets, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
      · intro d hd
        simp only [List.mem_map] at hd
        rcases hd with ⟨d0, hd0, rfl⟩
        by_cases hc : d0.id == devId <;> simp [hc, h.devTicketCons d0 hd0]
      · intro p hp
        simp only [List.mem_map] at hp
        rcases hp with ⟨p0, hp0, rfl⟩
        by_cases hc : p0.id == devId && p0.status == .pending <;> simp [hc, h.pendTicketCons p0 hp0]
      · intro d hd
        simp only [List.mem_map] at hd
        rcases hd with ⟨d0, hd0, rfl⟩
        by_cases hc : d0.id == devId <;> simp [hc, h.devIdLtNext d0 hd0]
      · intro p hp
        simp only [List.mem_map] at hp
        rcases hp with ⟨p0, hp0, rfl⟩
        by_cases hc : p0.id == devId && p0.status == .pending <;> simp [hc, h.pendIdLtNext p0 hp0]
      · apply nodup_map_id_preserved PairedDevice.id _ _ st.devices h.devIdsNodup
        intro d0; by_cases hc : d0.id == devId <;> simp [hc]
      · apply nodup_map_id_preserved PendingDevice.id _ _ st.pending h.pendIdsNodup
        intro p0; by_cases hc : p0.id == devId && p0.status == .pending <;> simp [hc]
      · intro p hp hpSt d hd
        simp only [List.mem_map] at hp hd
        rcases hp with ⟨p0, hp0, rfl⟩
        rcases hd with ⟨d0, hd0, rfl⟩
        by_cases hc : p0.id == devId && p0.status == .pending
        · simp [hc] at hpSt
        · simp only [hc, Bool.false_eq_true, ↓reduceIte] at hpSt ⊢
          have hdId : (if d0.id == devId then { d0 with revoked := true } else d0).id = d0.id := by
            by_cases h2 : d0.id == devId <;> simp [h2]
          rw [hdId]
          exact h.pendDisjDev p0 hp0 hpSt d0 hd0
      · intro s hs
        simp only [List.mem_filter, bne_iff_ne, ne_eq] at hs
        rcases h.sessValid s hs.1 with ⟨d0, hd0, hdId, hdRev⟩
        have hne : d0.id ≠ devId := hdId ▸ hs.2
        refine ⟨d0, ?_, hdId, hdRev⟩
        refine List.mem_map.mpr ⟨d0, hd0, ?_⟩
        simp [beq_false_of_ne hne]

/-- **Theorem 3**: Multi-step trace preservation of `RemoteHostState.WF`. -/
theorem remoteRunTrace_preserves_wf (st : RemoteHostState) (h : st.WF) (acts : List RemoteAction) :
    (remoteRunTrace st acts).WF := by
  induction acts generalizing st with
  | nil => exact h
  | cons a as ih => exact ih (remoteStep st a) (remoteStep_preserves_wf st h a)

/-- **Theorem 4 (Single-Use Ticket Safety — Rules out TOCTOU)**: Across ANY reachable trace of
    arbitrary interleaved ticket minting, pairing requests, failures, SAS approvals, and
    revocations, a pairing ticket authorizes **at most 1 device**: any two paired devices sharing
    a `ticketId` must have the exact same `id`. -/
theorem single_use_at_most_one_device (requireSas : Bool) (acts : List RemoteAction)
    (d1 d2 : PairedDevice)
    (h1 : d1 ∈ (remoteRunTrace (RemoteHostState.init requireSas) acts).devices)
    (h2 : d2 ∈ (remoteRunTrace (RemoteHostState.init requireSas) acts).devices)
    (htid : d1.ticketId = d2.ticketId) :
    d1.id = d2.id := by
  have hwf := remoteRunTrace_preserves_wf _ (remote_wf_init requireSas) acts
  have hc1 := hwf.devTicketCons d1 h1
  have hc2 := hwf.devTicketCons d2 h2
  rw [htid] at hc1
  rw [hc1] at hc2
  injection hc2

/-- **Theorem 5 (Consumed Ticket Replay Rejection)**: Once a ticket has been consumed by a pairing
    request, any subsequent `pairRequest` using that ticket is a strict no-op. -/
theorem consumed_ticket_rejects_replay (st : RemoteHostState) (tid claimer now : Nat) (sigOk : Bool)
    (hcons : st.tickets tid = .consumed claimer) :
    pairRequest st tid now sigOk = st := by
  unfold pairRequest
  rw [hcons]

/-- **Theorem 6 (Rate-Limit Revoked Ticket Rejection)**: Once a ticket reaches `MAX_PAIR_FAILURES`
    and is revoked, any subsequent `pairRequest` using that ticket is a strict no-op. -/
theorem revoked_ticket_rejects_pair (st : RemoteHostState) (tid now : Nat) (sigOk : Bool)
    (hrev : st.tickets tid = .revoked) :
    pairRequest st tid now sigOk = st := by
  unfold pairRequest
  rw [hrev]

/-- **Theorem 7 (Immediate Revocation Invalidation)**: Immediately after `revokeDevice st devId`,
    no bearer token can authenticate as `devId`. -/
theorem revokeDevice_invalidates_immediately (st : RemoteHostState) (devId tok : Nat) :
    authenticate (revokeDevice st devId) tok ≠ some devId := by
  dsimp only [authenticate, revokeDevice]
  intro hauth
  cases hs : (st.sessions.filter (fun s => s.deviceId != devId)).find? (fun s => s.token == tok) with
  | none => rw [hs] at hauth; cases hauth
  | some s =>
      rw [hs] at hauth; dsimp only at hauth
      have hsm := List.mem_of_find?_eq_some hs
      simp only [List.mem_filter, bne_iff_ne, ne_eq] at hsm
      cases hd : (st.devices.map (fun d => if d.id == devId then { d with revoked := true } else d)).find?
                   (fun d => d.id == s.deviceId && !d.revoked) with
      | none => rw [hd] at hauth; cases hauth
      | some d =>
          rw [hd] at hauth; dsimp only at hauth
          have hdPred := List.find?_some hd
          have hdId : d.id = s.deviceId := beq_iff_eq.mp (Bool.and_eq_true_iff.mp hdPred).1
          injection hauth with heq
          exact hsm.2 (hdId.symm.trans heq)

/-- Helper predicate: device `devId` is permanently revoked (no live sessions, no pending SAS
    approval, every existing device record with `id = devId` has `revoked = true`, and
    `devId < nextDeviceId` so future fresh pairings allocate strictly greater IDs). -/
def PermanentlyRevoked (st : RemoteHostState) (devId : Nat) : Prop :=
  devId < st.nextDeviceId ∧
  (∀ d ∈ st.devices, d.id = devId → d.revoked = true) ∧
  (∀ p ∈ st.pending, p.id = devId → p.status ≠ .pending) ∧
  (∀ s ∈ st.sessions, s.deviceId ≠ devId)

private theorem permanentlyRevoked_after_revoke (st : RemoteHostState) (devId : Nat)
    (hlt : devId < st.nextDeviceId) :
    PermanentlyRevoked (revokeDevice st devId) devId := by
  refine ⟨hlt, ?_, ?_, ?_⟩
  · intro d hd hid
    simp only [revokeDevice, List.mem_map] at hd
    rcases hd with ⟨d0, _, rfl⟩
    by_cases hEq : d0.id == devId
    · simp [hEq]
    · simp only [hEq, Bool.false_eq_true, ↓reduceIte] at hid
      exact absurd (beq_iff_eq.mpr hid) hEq
  · intro p hp hid
    simp only [revokeDevice, List.mem_map] at hp
    rcases hp with ⟨p0, _, rfl⟩
    by_cases hEq : p0.id == devId && p0.status == .pending
    · simp [hEq]
    · simp only [hEq, Bool.false_eq_true, ↓reduceIte] at hid ⊢
      intro hst
      exact hEq (by simp [hid, hst])
  · intro s hs
    simp only [revokeDevice, List.mem_filter, bne_iff_ne, ne_eq] at hs
    exact hs.2

private theorem permanentlyRevoked_preserved (st : RemoteHostState) (devId : Nat)
    (hrev : PermanentlyRevoked st devId) (act : RemoteAction) :
    PermanentlyRevoked (remoteStep st act) devId := by
  rcases hrev with ⟨hlt, hdevs, hpends, hsess⟩
  cases act with
  | mintTicket exp =>
      dsimp only [remoteStep, mintTicket]
      exact ⟨hlt, hdevs, hpends, hsess⟩
  | pairRequest tid now sigOk =>
      dsimp only [remoteStep, pairRequest]
      cases htick : st.tickets tid with
      | unminted => exact ⟨hlt, hdevs, hpends, hsess⟩
      | consumed _ => exact ⟨hlt, hdevs, hpends, hsess⟩
      | revoked => exact ⟨hlt, hdevs, hpends, hsess⟩
      | available exp fails =>
          dsimp only
          by_cases hok : now < exp && sigOk
          · simp only [hok, ↓reduceIte]
            cases st.requireSas
            · simp only [Bool.false_eq_true, ↓reduceIte]
              refine ⟨by dsimp only; omega, ?_, hpends, ?_⟩
              · intro d hd hid
                dsimp only at hd ⊢
                simp only [List.mem_cons] at hd
                rcases hd with rfl | hdOld
                · dsimp only at hid; omega
                · exact hdevs d hdOld hid
              · intro s hs
                dsimp only at hs ⊢
                simp only [List.mem_cons] at hs
                rcases hs with rfl | hsOld
                · dsimp only; omega
                · exact hsess s hsOld
            · simp only [↓reduceIte]
              refine ⟨by dsimp only; omega, hdevs, ?_, hsess⟩
              intro p hp hid
              dsimp only at hp ⊢
              simp only [List.mem_cons] at hp
              rcases hp with rfl | hpOld
              · dsimp only at hid; omega
              · exact hpends p hpOld hid
          · simp only [hok, Bool.false_eq_true, ↓reduceIte]
            unfold recordPairFailure; rw [htick]
            exact ⟨hlt, hdevs, hpends, hsess⟩
  | confirmPending cid =>
      dsimp only [remoteStep, confirmPending]
      cases hfind : st.pending.find? (fun p => p.id == cid && p.status == .pending) with
      | none => exact ⟨hlt, hdevs, hpends, hsess⟩
      | some rec =>
          dsimp only
          have hrecMem := List.mem_of_find?_eq_some hfind
          have hrecPred := List.find?_some hfind
          have hrecSt : rec.status = .pending :=
            beq_iff_eq.mp (Bool.and_eq_true_iff.mp hrecPred).2
          have hne : rec.id ≠ devId := by
            intro heq; exact hpends rec hrecMem heq hrecSt
          refine ⟨hlt, ?_, ?_, ?_⟩
          · intro d hd hid
            simp only [List.mem_cons] at hd
            rcases hd with rfl | hdOld
            · exact absurd hid hne
            · exact hdevs d hdOld hid
          · intro p hp hid
            simp only [List.mem_map] at hp
            rcases hp with ⟨p0, hp0, rfl⟩
            by_cases hc : p0.id == cid && p0.status == .pending
            · simp [hc]
            · simp only [hc, Bool.false_eq_true, ↓reduceIte] at hid ⊢
              exact hpends p0 hp0 hid
          · intro s hs
            simp only [List.mem_cons] at hs
            rcases hs with rfl | hsOld
            · exact hne
            · exact hsess s hsOld
  | rejectPending cid =>
      dsimp only [remoteStep, rejectPending]
      refine ⟨hlt, hdevs, ?_, hsess⟩
      intro p hp hid
      simp only [List.mem_map] at hp
      rcases hp with ⟨p0, hp0, rfl⟩
      by_cases hc : p0.id == cid && p0.status == .pending
      · simp [hc]
      · simp only [hc, Bool.false_eq_true, ↓reduceIte] at hid ⊢
        exact hpends p0 hp0 hid
  | revokeDevice rid =>
      dsimp only [remoteStep, revokeDevice]
      refine ⟨hlt, ?_, ?_, ?_⟩
      · intro d hd hid
        simp only [List.mem_map] at hd
        rcases hd with ⟨d0, hd0, rfl⟩
        by_cases hc : d0.id == rid
        · simp [hc]
        · simp only [hc, Bool.false_eq_true, ↓reduceIte] at hid ⊢
          exact hdevs d0 hd0 hid
      · intro p hp hid
        simp only [List.mem_map] at hp
        rcases hp with ⟨p0, hp0, rfl⟩
        by_cases hc : p0.id == rid && p0.status == .pending
        · simp [hc]
        · simp only [hc, Bool.false_eq_true, ↓reduceIte] at hid ⊢
          exact hpends p0 hp0 hid
      · intro s hs
        simp only [List.mem_filter] at hs
        exact hsess s hs.1

/-- **Theorem 8 (Revocation Finality Across Arbitrary Traces)**: Once a paired device `devId` is
    revoked, NO subsequent authenticated request under ANY future trace of actions can ever
    authenticate as `devId` again (a user must re-pair as a fresh device ID). -/
theorem revocation_finality_trace (st : RemoteHostState) (h : st.WF) (d : PairedDevice)
    (hd : d ∈ st.devices) (future : List RemoteAction) (tok : Nat) :
    authenticate (remoteRunTrace (revokeDevice st d.id) future) tok ≠ some d.id := by
  have hpr0 : PermanentlyRevoked (revokeDevice st d.id) d.id :=
    permanentlyRevoked_after_revoke st d.id (h.devIdLtNext d hd)
  have hpr : PermanentlyRevoked (remoteRunTrace (revokeDevice st d.id) future) d.id := by
    have aux : ∀ (acts : List RemoteAction) (s : RemoteHostState),
        PermanentlyRevoked s d.id → PermanentlyRevoked (remoteRunTrace s acts) d.id := by
      intro acts
      induction acts with
      | nil => intro s hs; exact hs
      | cons a as ih => intro s hs; exact ih (remoteStep s a) (permanentlyRevoked_preserved s d.id hs a)
    exact aux future (revokeDevice st d.id) hpr0
  dsimp only [authenticate]
  intro hauth
  cases hs : (remoteRunTrace (revokeDevice st d.id) future).sessions.find? (fun s => s.token == tok) with
  | none => rw [hs] at hauth; cases hauth
  | some s =>
      rw [hs] at hauth; dsimp only at hauth
      have hsm := List.mem_of_find?_eq_some hs
      cases hdf : (remoteRunTrace (revokeDevice st d.id) future).devices.find?
                    (fun x => x.id == s.deviceId && !x.revoked) with
      | none => rw [hdf] at hauth; cases hauth
      | some x =>
          rw [hdf] at hauth; dsimp only at hauth
          have hxPred := List.find?_some hdf
          have hxId : x.id = s.deviceId := beq_iff_eq.mp (Bool.and_eq_true_iff.mp hxPred).1
          injection hauth with heq
          exact hpr.2.2.2 s hsm (hxId.symm.trans heq)

/-! ## Part 2: ReachMyDevice Auth-Gate & Epoch Isolation (`lib/rmd/viewer.ts`) -/

/-- RMD connection phases (`RmdConnectionPhase` in `lib/rmd/viewer.ts`). -/
inductive RmdPhase where
  | connecting
  | verifyingHost
  | awaitingPassword
  | connected
  | disconnected
  | refused
  deriving DecidableEq, Repr

/-- Sensitive interactive actions that MUST be gated on full authentication (`Connected`). -/
inductive RmdActionKind where
  | mouseMove
  | mouseButton
  | mouseScroll
  | keyEvent
  | specialCombo
  | fileOffer
  | fileChunk
  | clipboardSend
  deriving DecidableEq, Repr

/-- Whether an action is interactive input (additionally blocked by `viewOnly`). -/
def RmdActionKind.isInput : RmdActionKind → Bool
  | .mouseMove | .mouseButton | .mouseScroll | .keyEvent | .specialCombo => true
  | .fileOffer | .fileChunk | .clipboardSend => false

/-- RMD viewer session state with monotonic session epoch. -/
structure RmdState where
  epoch            : Nat
  phase            : RmdPhase
  hostVerified     : Bool
  passwordAccepted : Bool
  viewOnly         : Bool
  acceptedActions  : Nat
  deriving DecidableEq, Repr

/-- Events arriving at `RmdViewerSession` (each carrying its originating session epoch). -/
inductive RmdEvent where
  | startSession
  | dataChannelOpen (evEpoch : Nat)
  | hostAckOk (evEpoch : Nat) (passwordRequired : Bool)
  | hostAckFailed (evEpoch : Nat)
  | submitPassword (evEpoch : Nat)
  | passwordAccepted (evEpoch : Nat)
  | disconnect (evEpoch : Nat)
  | setViewOnly (evEpoch : Nat) (on : Bool)
  | userAction (evEpoch : Nat) (kind : RmdActionKind)
  deriving DecidableEq, Repr

/-- Initial RMD viewer state. -/
def RmdState.init : RmdState :=
  { epoch            := 0
  , phase            := .connecting
  , hostVerified     := false
  , passwordAccepted := false
  , viewOnly         := false
  , acceptedActions  := 0 }

/-- Strict auth-gate check: actions are accepted ONLY when the event epoch is current,
    `phase = .connected`, both Ed25519 host verification and password authentication succeeded,
    and input actions respect `viewOnly`. -/
def canAcceptAction (st : RmdState) (evEpoch : Nat) (kind : RmdActionKind) : Bool :=
  evEpoch == st.epoch &&
  st.phase == .connected &&
  st.hostVerified &&
  st.passwordAccepted &&
  (if kind.isInput then !st.viewOnly else true)

/-- Single-step RMD viewer state machine. -/
def rmdStep (st : RmdState) : RmdEvent → RmdState
  | .startSession =>
      { st with
        epoch            := st.epoch + 1
        phase            := .connecting
        hostVerified     := false
        passwordAccepted := false }
  | .dataChannelOpen ep =>
      if ep == st.epoch && st.phase == .connecting then
        { st with phase := .verifyingHost }
      else st
  | .hostAckOk ep pwRequired =>
      if ep == st.epoch && st.phase == .verifyingHost then
        if pwRequired then
          { st with phase := .awaitingPassword, hostVerified := true, passwordAccepted := false }
        else
          { st with phase := .connected, hostVerified := true, passwordAccepted := true }
      else st
  | .hostAckFailed ep =>
      if ep == st.epoch then
        { st with phase := .refused, hostVerified := false, passwordAccepted := false }
      else st
  | .submitPassword ep =>
      if ep == st.epoch && st.phase == .awaitingPassword && st.hostVerified then
        { st with phase := .verifyingHost }
      else st
  | .passwordAccepted ep =>
      if ep == st.epoch && st.phase == .verifyingHost && st.hostVerified then
        { st with phase := .connected, passwordAccepted := true }
      else st
  | .disconnect ep =>
      if ep == st.epoch then
        { st with phase := .disconnected, hostVerified := false, passwordAccepted := false }
      else st
  | .setViewOnly ep on =>
      if ep == st.epoch then { st with viewOnly := on } else st
  | .userAction ep kind =>
      if canAcceptAction st ep kind then
        { st with acceptedActions := st.acceptedActions + 1 }
      else st

/-- Run a trace of RMD viewer events. -/
def rmdRunTrace (st : RmdState) (evs : List RmdEvent) : RmdState :=
  evs.foldl rmdStep st

/-- Security invariant for `RmdState`: reaching `.connected` ALWAYS implies both Ed25519 host
    verification AND password authentication succeeded; `.awaitingPassword` NEVER has
    `passwordAccepted = true`. -/
structure RmdState.WF (st : RmdState) : Prop where
  connectedFullAuth : st.phase = .connected → st.hostVerified = true ∧ st.passwordAccepted = true
  awaitingNoPw      : st.phase = .awaitingPassword → st.passwordAccepted = false
  refusedUnauth     : st.phase = .refused → st.hostVerified = false ∧ st.passwordAccepted = false
  disconnUnauth     : st.phase = .disconnected → st.hostVerified = false ∧ st.passwordAccepted = false

/-- **Theorem 9**: Initial `RmdState` is well-formed. -/
theorem rmd_wf_init : RmdState.init.WF := by
  refine ⟨?_, ?_, ?_, ?_⟩ <;> (intro h; cases h)

/-- **Theorem 10**: Every `RmdEvent` preserves `RmdState.WF`. -/
theorem rmdStep_preserves_wf (st : RmdState) (h : st.WF) (ev : RmdEvent) :
    (rmdStep st ev).WF := by
  cases ev with
  | startSession =>
      refine ⟨?_, ?_, ?_, ?_⟩ <;> (intro hc; cases hc)
  | dataChannelOpen ep =>
      unfold rmdStep
      by_cases hc : ep == st.epoch && st.phase == .connecting
      · simp only [hc, ↓reduceIte]
        refine ⟨?_, ?_, ?_, ?_⟩ <;> (intro hx; cases hx)
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]; exact h
  | hostAckOk ep pwReq =>
      unfold rmdStep
      by_cases hc : ep == st.epoch && st.phase == .verifyingHost
      · simp only [hc, ↓reduceIte]
        cases pwReq
        · simp only [Bool.false_eq_true, ↓reduceIte]
          refine ⟨fun _ => ⟨rfl, rfl⟩, ?_, ?_, ?_⟩ <;> (intro hx; cases hx)
        · simp only [↓reduceIte]
          refine ⟨?_, fun _ => rfl, ?_, ?_⟩ <;> (intro hx; cases hx)
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]; exact h
  | hostAckFailed ep =>
      unfold rmdStep
      by_cases hc : ep == st.epoch
      · simp only [hc, ↓reduceIte]
        refine ⟨?_, ?_, fun _ => ⟨rfl, rfl⟩, ?_⟩ <;> (intro hx; cases hx)
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]; exact h
  | submitPassword ep =>
      unfold rmdStep
      by_cases hc : ep == st.epoch && st.phase == .awaitingPassword && st.hostVerified
      · simp only [hc, ↓reduceIte]
        refine ⟨?_, ?_, ?_, ?_⟩ <;> (intro hx; cases hx)
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]; exact h
  | passwordAccepted ep =>
      unfold rmdStep
      by_cases hc : ep == st.epoch && st.phase == .verifyingHost && st.hostVerified
      · simp only [hc, ↓reduceIte]
        have hv : st.hostVerified = true := (Bool.and_eq_true_iff.mp hc).2
        refine ⟨fun _ => ⟨hv, rfl⟩, ?_, ?_, ?_⟩ <;> (intro hx; cases hx)
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]; exact h
  | disconnect ep =>
      unfold rmdStep
      by_cases hc : ep == st.epoch
      · simp only [hc, ↓reduceIte]
        refine ⟨?_, ?_, ?_, fun _ => ⟨rfl, rfl⟩⟩ <;> (intro hx; cases hx)
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]; exact h
  | setViewOnly ep on =>
      unfold rmdStep
      by_cases hc : ep == st.epoch
      · simp only [hc, ↓reduceIte]
        exact ⟨h.connectedFullAuth, h.awaitingNoPw, h.refusedUnauth, h.disconnUnauth⟩
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]; exact h
  | userAction ep kind =>
      unfold rmdStep
      by_cases hc : canAcceptAction st ep kind
      · simp only [hc, ↓reduceIte]
        exact ⟨h.connectedFullAuth, h.awaitingNoPw, h.refusedUnauth, h.disconnUnauth⟩
      · simp only [hc, Bool.false_eq_true, ↓reduceIte]; exact h

/-- **Theorem 11**: Multi-step trace preservation of `RmdState.WF`. -/
theorem rmdRunTrace_preserves_wf (st : RmdState) (h : st.WF) (evs : List RmdEvent) :
    (rmdRunTrace st evs).WF := by
  induction evs generalizing st with
  | nil => exact h
  | cons e es ih => exact ih (rmdStep st e) (rmdStep_preserves_wf st h e)

/-- **Theorem 12 (RMD Auth-Gate Safety)**: Any accepted input/file/clipboard action guarantees
    `phase = .connected`, `hostVerified = true`, `passwordAccepted = true`, and current epoch. -/
theorem rmd_auth_gate_safety (st : RmdState) (evEpoch : Nat) (kind : RmdActionKind)
    (hacc : canAcceptAction st evEpoch kind = true) :
    evEpoch = st.epoch ∧
    st.phase = .connected ∧
    st.hostVerified = true ∧
    st.passwordAccepted = true := by
  unfold canAcceptAction at hacc
  simp only [Bool.and_eq_true, beq_iff_eq] at hacc
  exact ⟨hacc.1.1.1.1, hacc.1.1.1.2, hacc.1.1.2, hacc.1.2⟩

/-- **Theorem 13 (Zero Pre-Password / Non-Connected Leak)**: Whenever `st.phase ≠ .connected`
    (covering `.connecting`, `.verifyingHost`, `.awaitingPassword`, `.disconnected`, `.refused`),
    ZERO input, file, or clipboard actions can be accepted, and `rmdStep` is a strict no-op. -/
theorem rmd_no_pre_password_leak (st : RmdState) (evEpoch : Nat) (kind : RmdActionKind)
    (hnot : st.phase ≠ .connected) :
    canAcceptAction st evEpoch kind = false ∧
    rmdStep st (.userAction evEpoch kind) = st := by
  have hfalse : canAcceptAction st evEpoch kind = false := by
    cases h : canAcceptAction st evEpoch kind
    · rfl
    · exact absurd (rmd_auth_gate_safety st evEpoch kind h).2.1 hnot
  exact ⟨hfalse, by simp [rmdStep, hfalse]⟩

/-- Extract the epoch carried by an epoch-scoped event (`none` for `startSession`). -/
def RmdEvent.epoch? : RmdEvent → Option Nat
  | .startSession         => none
  | .dataChannelOpen ep   => some ep
  | .hostAckOk ep _       => some ep
  | .hostAckFailed ep     => some ep
  | .submitPassword ep    => some ep
  | .passwordAccepted ep  => some ep
  | .disconnect ep        => some ep
  | .setViewOnly ep _     => some ep
  | .userAction ep _      => some ep

/-- **Theorem 14 (Stale Session Epoch Isolation)**: Any async callback or user action carrying a
    stale epoch (`ev.epoch? = some ep` with `ep ≠ st.epoch`) can NEVER mutate `st`. -/
theorem rmd_stale_epoch_cannot_mutate (st : RmdState) (ev : RmdEvent) (ep : Nat)
    (hep : ev.epoch? = some ep) (hstale : ep ≠ st.epoch) :
    rmdStep st ev = st := by
  have hbeq : (ep == st.epoch) = false := beq_false_of_ne hstale
  cases ev with
  | startSession => cases hep
  | dataChannelOpen e =>
      injection hep with heq; subst heq; simp [rmdStep, hbeq]
  | hostAckOk e pw =>
      injection hep with heq; subst heq; simp [rmdStep, hbeq]
  | hostAckFailed e =>
      injection hep with heq; subst heq; simp [rmdStep, hbeq]
  | submitPassword e =>
      injection hep with heq; subst heq; simp [rmdStep, hbeq]
  | passwordAccepted e =>
      injection hep with heq; subst heq; simp [rmdStep, hbeq]
  | disconnect e =>
      injection hep with heq; subst heq; simp [rmdStep, hbeq]
  | setViewOnly e on =>
      injection hep with heq; subst heq; simp [rmdStep, hbeq]
  | userAction e kind =>
      injection hep with heq; subst heq; simp [rmdStep, canAcceptAction, hbeq]

/-- **Theorem 15 (Monotonic Session Epoch)**: Across any event trace, `st.epoch` never decreases. -/
theorem rmd_epoch_monotonic_trace (st : RmdState) (evs : List RmdEvent) :
    st.epoch ≤ (rmdRunTrace st evs).epoch := by
  induction evs generalizing st with
  | nil => exact Nat.le_refl _
  | cons e es ih =>
      have h1 : st.epoch ≤ (rmdStep st e).epoch := by
        cases e with
        | startSession => dsimp only [rmdStep]; omega
        | dataChannelOpen ep => dsimp only [rmdStep]; by_cases c : ep == st.epoch && st.phase == .connecting <;> simp [c]
        | hostAckOk ep pw =>
            dsimp only [rmdStep]
            by_cases c : ep == st.epoch && st.phase == .verifyingHost
            · simp only [c, ↓reduceIte]; cases pw <;> simp
            · simp [c]
        | hostAckFailed ep => dsimp only [rmdStep]; by_cases c : ep == st.epoch <;> simp [c]
        | submitPassword ep => dsimp only [rmdStep]; by_cases c : ep == st.epoch && st.phase == .awaitingPassword && st.hostVerified <;> simp [c]
        | passwordAccepted ep => dsimp only [rmdStep]; by_cases c : ep == st.epoch && st.phase == .verifyingHost && st.hostVerified <;> simp [c]
        | disconnect ep => dsimp only [rmdStep]; by_cases c : ep == st.epoch <;> simp [c]
        | setViewOnly ep on => dsimp only [rmdStep]; by_cases c : ep == st.epoch <;> simp [c]
        | userAction ep kind => dsimp only [rmdStep]; by_cases c : canAcceptAction st ep kind <;> simp [c]
      exact Nat.le_trans h1 (ih (rmdStep st e))

end QuttyFormal.RemoteSecurity
