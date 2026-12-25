/-!
# Formal Verification of Qutty's RFB 3.x + VeNCrypt Wire-Protocol Framing (`lib/remote/rfb.ts`)

Machine-checked Lean 4 proofs (zero `sorry`, zero custom axioms) of the RFB (RFC 6143) + VeNCrypt
0.2 incremental parser state machine in `lib/remote/rfb.ts`:

- **Disjoint Phase-Payload Union**: every phase (`serverVersion`, `securityTypes`, `vencryptVersion`,
  `vencryptSubtypes`, `vencryptAck`, `vencryptTls`, `awaitingVncChallenge`, `awaitingVencryptPlain`,
  `securityResult`, `serverInit`, `ready (fb : FbUpdateState)`, `awaitingPassword`, `error`) carries
  only its phase-valid payload, making illegal cross-phase combinations unrepresentable.
- **Strict Progress (`step_cont_strict_progress`)**: every `step` transition that returns `.cont`
  (telling the `while (step())` loop to keep running) EITHER strictly decreases the number of
  remaining buffered bytes (`next.buf.length < st.buf.length`) OR leaves `buf.length` unchanged and
  strictly decreases the well-founded `phaseMeasure : RfbPhase → Nat`.
- **Unconditional Loop Termination (`drain`, `drain_terminates_bounded`, `drain_reaches_quiescent`)**:
  using the composite measure `progressMeasure st := st.buf.length * 10 + phaseMeasure st.phase`,
  the exact `while (step())` parser loop is defined by **total well-founded recursion** (no fuel
  hack!) and is proved to terminate on EVERY finite input byte stream in at most
  `progressMeasure st` steps, ruling out infinite-loop DoS bugs from malicious/crafted VNC servers.
- **Error Absorption & Ready-Gating (`error_is_absorbing`, `input_gated_on_ready`)**: once the
  parser enters `.error`, neither `step` nor `feed` can ever leave `.error`, and pointer/key/clipboard
  messages are gated strictly on `.ready`.
-/

namespace QuttyFormal.RfbFraming

/-- Framebuffer update sub-state while in `RfbPhase.ready`. -/
inductive FbUpdateState where
  | idle
  | readingRects (remaining : Nat)
  deriving DecidableEq, Repr

/-- Disjoint phase-payload union mirroring `RfbClient` (`lib/remote/rfb.ts`). -/
inductive RfbPhase where
  | serverVersion
  | securityTypes (minor : Nat)
  | vencryptVersion
  | vencryptSubtypes
  | vencryptAck (subtype : Nat)
  | vencryptTls (subtype : Nat)
  | awaitingVncChallenge (hasPassword : Bool)
  | awaitingVencryptPlain (hasPassword : Bool)
  | securityResult (minor : Nat)
  | serverInit
  | ready (fb : FbUpdateState)
  | awaitingPassword
  | error
  deriving DecidableEq, Repr

/-- Parser state: current phase + remaining unread byte buffer. -/
structure RfbState where
  phase : RfbPhase
  buf   : List UInt8
  deriving DecidableEq, Repr

/-- Outcome of one `step` call in `while (step())`. -/
inductive StepOutcome where
  | cont (next : RfbState)   -- returned `true`: loop continues
  | wait (next : RfbState)   -- returned `false`: waiting for more bytes / TLS / password
  | failed (next : RfbState) -- returned `false`: entered `.error`
  deriving DecidableEq, Repr

/-- Helper: big-endian 16-bit unsigned integer at offset `off`. -/
def getU16BE (buf : List UInt8) (off : Nat) : Nat :=
  let b0 := (buf.getD off 0).toNat
  let b1 := (buf.getD (off + 1) 0).toNat
  b0 * 256 + b1

/-- Helper: big-endian 32-bit unsigned integer at offset `off`. -/
def getU32BE (buf : List UInt8) (off : Nat) : Nat :=
  let b0 := (buf.getD off 0).toNat
  let b1 := (buf.getD (off + 1) 0).toNat
  let b2 := (buf.getD (off + 2) 0).toNat
  let b3 := (buf.getD (off + 3) 0).toNat
  ((b0 * 256 + b1) * 256 + b2) * 256 + b3

/-- Whether the client is permitted to send pointer, key, or clipboard messages. -/
def canSendInput : RfbPhase → Bool
  | .ready _ => true
  | _        => false

/-- Well-founded phase rank strictly decreasing along non-consuming handshake transitions.
    Always `≤ 9`. -/
def phaseMeasure : RfbPhase → Nat
  | .serverVersion           => 9
  | .securityTypes _         => 8
  | .vencryptVersion         => 7
  | .vencryptSubtypes        => 6
  | .vencryptAck _           => 5
  | .vencryptTls _           => 4
  | .awaitingVncChallenge _  => 3
  | .awaitingVencryptPlain _ => 3
  | .securityResult _        => 2
  | .serverInit              => 1
  | .ready _                 => 0
  | .awaitingPassword        => 0
  | .error                   => 0

/-- Composite strictly-decreasing termination measure for the `while (step())` loop. -/
def progressMeasure (st : RfbState) : Nat :=
  st.buf.length * 10 + phaseMeasure st.phase

/-- Well-formedness bound: `phaseMeasure p ≤ 9`. -/
theorem phaseMeasure_le_nine (p : RfbPhase) : phaseMeasure p ≤ 9 := by
  cases p <;> simp [phaseMeasure]

/-- RFB constants matching `lib/remote/rfb.ts`. -/
def RFB_SEC_NONE      : Nat := 1
def RFB_SEC_VNC_AUTH  : Nat := 2
def RFB_SEC_VENCRYPT  : Nat := 19
def VENCRYPT_PLAIN    : Nat := 256
def RFB_ENC_RAW       : Nat := 0
def RFB_ENC_COPY_RECT : Nat := 1
def RFB_ENC_TIGHT     : Nat := 7
def RFB_ENC_ZRLE      : Nat := 16
/-- Two's-complement u32 representation of `-223` (`RFB_ENC_DESKTOP_SIZE`). -/
def RFB_ENC_DESKTOP_SIZE_U32 : Nat := 4294967073

/-- Next framebuffer update state after consuming one rectangle. -/
def nextFbState (rem : Nat) : FbUpdateState :=
  if rem ≤ 1 then .idle else .readingRects (rem - 1)

/-- Parsed RFB minor version from the 11th version-banner byte (`'8'` → 8, `'7'` → 7, else 3). -/
def parseRfbMinor (b : UInt8) : Nat :=
  let d := b.toNat
  if d ≥ 56 then 8 else if d == 55 then 7 else 3

/-- Next phase after RFB 3.7 / 3.8 `RFB_SEC_NONE` negotiation. -/
def secNonePhase (minor : Nat) : RfbPhase :=
  if minor ≥ 8 then .securityResult minor else .serverInit

/-- Next framebuffer update state from `FramebufferUpdate` rectangle count. -/
def fbStateFromCount (count : Nat) : FbUpdateState :=
  if count == 0 then .idle else .readingRects count

/-- Advance one rectangle in `FramebufferUpdate` (`#stepRect` in `lib/remote/rfb.ts`). -/
def stepRect (buf : List UInt8) (rem : Nat) : StepOutcome :=
  if buf.length < 12 then
    .wait { phase := .ready (.readingRects rem), buf }
  else
    let w := getU16BE buf 4
    let h := getU16BE buf 6
    let enc := getU32BE buf 8
    let nfb := nextFbState rem
    if enc == RFB_ENC_DESKTOP_SIZE_U32 then
      .cont { phase := .ready nfb, buf := buf.drop 12 }
    else if enc == RFB_ENC_COPY_RECT then
      if buf.length < 16 then
        .wait { phase := .ready (.readingRects rem), buf }
      else
        .cont { phase := .ready nfb, buf := buf.drop 16 }
    else if enc == RFB_ENC_RAW then
      let need := 12 + w * h * 4
      if buf.length < need then
        .wait { phase := .ready (.readingRects rem), buf }
      else
        .cont { phase := .ready nfb, buf := buf.drop need }
    else if enc == RFB_ENC_ZRLE then
      if buf.length < 16 then
        .wait { phase := .ready (.readingRects rem), buf }
      else
        let zlen := getU32BE buf 12
        let need := 16 + zlen
        if buf.length < need then
          .wait { phase := .ready (.readingRects rem), buf }
        else
          .cont { phase := .ready nfb, buf := buf.drop need }
    else if enc == RFB_ENC_TIGHT then
      if buf.length < 13 then
        .wait { phase := .ready (.readingRects rem), buf }
      else
        let payloadLen := (buf.getD 12 0).toNat
        let need := 13 + payloadLen
        if buf.length < need then
          .wait { phase := .ready (.readingRects rem), buf }
        else
          .cont { phase := .ready nfb, buf := buf.drop need }
    else
      .failed { phase := .error, buf }

/-- Advance one server-to-client message in `.ready` (`#stepServerMessage` in `lib/remote/rfb.ts`). -/
def stepServerMessage (buf : List UInt8) (fb : FbUpdateState) : StepOutcome :=
  match fb with
  | .readingRects rem => stepRect buf rem
  | .idle =>
      match buf with
      | [] => .wait { phase := .ready .idle, buf := [] }
      | msgType :: _ =>
          match msgType.toNat with
          | 0 =>
              if buf.length < 4 then
                .wait { phase := .ready .idle, buf }
              else
                .cont { phase := .ready (fbStateFromCount (getU16BE buf 2)), buf := buf.drop 4 }
          | 1 =>
              if buf.length < 6 then
                .wait { phase := .ready .idle, buf }
              else
                let need := 6 + getU16BE buf 4 * 6
                if buf.length < need then
                  .wait { phase := .ready .idle, buf }
                else
                  .cont { phase := .ready .idle, buf := buf.drop need }
          | 2 =>
              .cont { phase := .ready .idle, buf := buf.drop 1 }
          | 3 =>
              if buf.length < 8 then
                .wait { phase := .ready .idle, buf }
              else
                let need := 8 + getU32BE buf 4
                if buf.length < need then
                  .wait { phase := .ready .idle, buf }
                else
                  .cont { phase := .ready .idle, buf := buf.drop need }
          | _ =>
              .failed { phase := .error, buf }

/-- Single-step transition of `RfbClient` (`#step` in `lib/remote/rfb.ts`). -/
def step (hasPassword tlsSupported : Bool) (st : RfbState) : StepOutcome :=
  match st.phase with
  | .serverVersion =>
      if st.buf.length < 12 then .wait st
      else if st.buf.getD 0 0 == 82 then
        .cont { phase := .securityTypes (parseRfbMinor (st.buf.getD 10 56)), buf := st.buf.drop 12 }
      else
        .failed { phase := .error, buf := st.buf.drop 12 }
  | .securityTypes minor =>
      if minor == 3 then
        if st.buf.length < 4 then .wait st
        else
          let sec := getU32BE st.buf 0
          let rest := st.buf.drop 4
          if sec == RFB_SEC_NONE then
            .cont { phase := .serverInit, buf := rest }
          else if sec == RFB_SEC_VNC_AUTH then
            .cont { phase := .awaitingVncChallenge hasPassword, buf := rest }
          else
            .failed { phase := .error, buf := rest }
      else if st.buf.length < 1 then .wait st
      else
        let count := (st.buf.getD 0 0).toNat
        if count == 0 then
          if st.buf.length < 5 then .wait st
          else
            let rlen := getU32BE st.buf 1
            if st.buf.length < 5 + rlen then .wait st
            else .failed { phase := .error, buf := st.buf.drop (5 + rlen) }
        else if st.buf.length < 1 + count then .wait st
        else
          let types := (st.buf.drop 1).take count
          let rest := st.buf.drop (1 + count)
          let hasVencrypt := types.any (fun b => b.toNat == RFB_SEC_VENCRYPT)
          let hasNone     := types.any (fun b => b.toNat == RFB_SEC_NONE)
          let hasVncAuth  := types.any (fun b => b.toNat == RFB_SEC_VNC_AUTH)
          if hasVencrypt && tlsSupported then
            .cont { phase := .vencryptVersion, buf := rest }
          else if hasNone then
            .cont { phase := secNonePhase minor, buf := rest }
          else if hasVncAuth then
            .cont { phase := .awaitingVncChallenge hasPassword, buf := rest }
          else if hasVencrypt then
            .cont { phase := .vencryptVersion, buf := rest }
          else
            .failed { phase := .error, buf := rest }
  | .vencryptVersion =>
      if st.buf.length < 2 then .wait st
      else .cont { phase := .vencryptSubtypes, buf := st.buf.drop 2 }
  | .vencryptSubtypes =>
      if st.buf.length < 2 then .wait st
      else if (st.buf.getD 0 0).toNat != 0 then
        .failed { phase := .error, buf := st.buf.drop 1 }
      else
        let subCount := (st.buf.getD 1 0).toNat
        let need := 2 + subCount * 4
        if st.buf.length < need then .wait st
        else
          let rest := st.buf.drop need
          if subCount == 0 then
            .failed { phase := .error, buf := rest }
          else
            let chosen := getU32BE st.buf 2
            if chosen == VENCRYPT_PLAIN then
              .cont { phase := .awaitingVencryptPlain hasPassword, buf := rest }
            else if tlsSupported then
              .cont { phase := .vencryptAck chosen, buf := rest }
            else
              .failed { phase := .error, buf := rest }
  | .vencryptAck sub =>
      if st.buf.length < 1 then .wait st
      else if (st.buf.getD 0 0).toNat == 1 then
        .wait { phase := .vencryptTls sub, buf := st.buf.drop 1 }
      else
        .failed { phase := .error, buf := st.buf.drop 1 }
  | .vencryptTls _ =>
      .wait st
  | .awaitingVncChallenge hasPw =>
      if st.buf.length < 16 then .wait st
      else if hasPw then
        .cont { phase := .securityResult 8, buf := st.buf.drop 16 }
      else
        .wait { phase := .awaitingPassword, buf := st.buf.drop 16 }
  | .awaitingVencryptPlain hasPw =>
      if hasPw then
        .cont { phase := .securityResult 8, buf := st.buf }
      else
        .wait { phase := .awaitingPassword, buf := st.buf }
  | .securityResult minor =>
      if st.buf.length < 4 then .wait st
      else if getU32BE st.buf 0 == 0 then
        .cont { phase := .serverInit, buf := st.buf.drop 4 }
      else if minor ≥ 8 then
        if st.buf.length < 8 then .wait st
        else
          let rlen := getU32BE st.buf 4
          if st.buf.length < 8 + rlen then .wait st
          else .failed { phase := .error, buf := st.buf.drop (8 + rlen) }
      else
        .failed { phase := .error, buf := st.buf.drop 4 }
  | .serverInit =>
      if st.buf.length < 24 then .wait st
      else
        let need := 24 + getU32BE st.buf 20
        if st.buf.length < need then .wait st
        else .cont { phase := .ready .idle, buf := st.buf.drop need }
  | .ready fb =>
      stepServerMessage st.buf fb
  | .awaitingPassword =>
      .wait st
  | .error =>
      .failed st

/-! ## Strict Progress & Well-Founded Loop Termination Proofs -/

private theorem drop_len_lt {α : Type} {xs : List α} {n : Nat}
    (hn : 0 < n) (hlen : n ≤ xs.length) :
    (xs.drop n).length < xs.length := by
  rw [List.length_drop]
  omega

private theorem stepRect_cont_strict {buf : List UInt8} {rem : Nat} {next : RfbState}
    (h : stepRect buf rem = .cont next) :
    next.buf.length < buf.length := by
  unfold stepRect at h
  split at h
  · cases h
  · try dsimp only at h
    split at h
    · injection h with heq; subst heq; exact drop_len_lt (by omega) (by omega)
    · split at h
      · split at h
        · cases h
        · injection h with heq; subst heq; exact drop_len_lt (by omega) (by omega)
      · split at h
        · try dsimp only at h
          split at h
          · cases h
          · injection h with heq; subst heq; exact drop_len_lt (by omega) (by omega)
        · split at h
          · split at h
            · cases h
            · try dsimp only at h
              split at h
              · cases h
              · injection h with heq; subst heq; exact drop_len_lt (by omega) (by omega)
          · split at h
            · split at h
              · cases h
              · try dsimp only at h
                split at h
                · cases h
                · injection h with heq; subst heq; exact drop_len_lt (by omega) (by omega)
            · cases h

private theorem stepServerMessage_cont_strict {buf : List UInt8} {fb : FbUpdateState} {next : RfbState}
    (h : stepServerMessage buf fb = .cont next) :
    next.buf.length < buf.length := by
  cases fb with
  | readingRects rem => exact stepRect_cont_strict h
  | idle =>
      cases buf with
      | nil => cases h
      | cons b bs =>
          unfold stepServerMessage at h
          dsimp only at h
          match hm : b.toNat with
          | 0 =>
              rw [hm] at h; dsimp only at h
              split at h
              · cases h
              · injection h with heq; subst heq; exact drop_len_lt (by omega) (by omega)
          | 1 =>
              rw [hm] at h; dsimp only at h
              split at h
              · cases h
              · split at h
                · cases h
                · injection h with heq; subst heq; exact drop_len_lt (by omega) (by omega)
          | 2 =>
              rw [hm] at h; dsimp only at h
              injection h with heq; subst heq
              exact drop_len_lt (by omega) (by simp)
          | 3 =>
              rw [hm] at h; dsimp only at h
              split at h
              · cases h
              · split at h
                · cases h
                · injection h with heq; subst heq; exact drop_len_lt (by omega) (by omega)
          | _ + 4 =>
              rw [hm] at h; cases h

/-- **Theorem 1 (Strict Progress)**: Every `step` transition that returns `.cont next` EITHER
    strictly consumes at least 1 byte (`next.buf.length < st.buf.length`) OR preserves `buf.length`
    and strictly advances the phase (`phaseMeasure next.phase < phaseMeasure st.phase`). -/
theorem step_cont_strict_progress (hasPw tls : Bool) (st next : RfbState)
    (h : step hasPw tls st = .cont next) :
    next.buf.length < st.buf.length ∨
    (next.buf.length = st.buf.length ∧ phaseMeasure next.phase < phaseMeasure st.phase) := by
  cases hp : st.phase with
  | serverVersion =>
      unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · cases h
      · split at h
        · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
        · cases h
  | securityTypes minor =>
      unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · split at h
        · cases h
        · split at h
          · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
          · split at h
            · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
            · cases h
      · split at h
        · cases h
        · split at h
          · split at h
            · cases h
            · split at h <;> cases h
          · split at h
            · cases h
            · split at h
              · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
              · split at h
                · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
                · split at h
                  · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
                  · split at h
                    · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
                    · cases h
  | vencryptVersion =>
      unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · cases h
      · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
  | vencryptSubtypes =>
      unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · cases h
      · split at h
        · cases h
        · split at h
          · cases h
          · split at h
            · cases h
            · split at h
              · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
              · split at h
                · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
                · cases h
  | vencryptAck sub =>
      unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · cases h
      · split at h <;> cases h
  | vencryptTls sub =>
      unfold step at h; rw [hp] at h; cases h
  | awaitingVncChallenge pw =>
      unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · cases h
      · split at h
        · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
        · cases h
  | awaitingVencryptPlain pw =>
      unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · injection h with heq; subst heq
        exact Or.inr ⟨rfl, by simp [hp, phaseMeasure]⟩
      · cases h
  | securityResult minor =>
      unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · cases h
      · split at h
        · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
        · split at h
          · split at h
            · cases h
            · split at h <;> cases h
          · cases h
  | serverInit =>
      unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · cases h
      · split at h
        · cases h
        · injection h with heq; subst heq; exact Or.inl (drop_len_lt (by omega) (by omega))
  | ready fb =>
      unfold step at h; rw [hp] at h; dsimp only at h
      exact Or.inl (stepServerMessage_cont_strict h)
  | awaitingPassword =>
      unfold step at h; rw [hp] at h; cases h
  | error =>
      unfold step at h; rw [hp] at h; cases h

/-- **Theorem 2 (Well-Founded Measure Descent)**: Every `.cont` transition strictly decreases
    `progressMeasure`. -/
theorem step_cont_decreases_measure (hasPw tls : Bool) (st next : RfbState)
    (h : step hasPw tls st = .cont next) :
    progressMeasure next < progressMeasure st := by
  have hprog := step_cont_strict_progress hasPw tls st next h
  have hle := phaseMeasure_le_nine next.phase
  unfold progressMeasure
  rcases hprog with hlen | ⟨hlen, hph⟩
  · omega
  · omega

/-- Total well-founded `while (step())` parser loop (`feed` in `lib/remote/rfb.ts`), returning
    `(finalState, stepsTaken)`. Lean 4 machine-checks total termination directly via
    `step_cont_decreases_measure` — no fuel parameter required! -/
def drain (hasPw tls : Bool) (st : RfbState) : RfbState × Nat :=
  match h : step hasPw tls st with
  | .cont next =>
      have : progressMeasure next < progressMeasure st :=
        step_cont_decreases_measure hasPw tls st next h
      let (fin, n) := drain hasPw tls next
      (fin, n + 1)
  | .wait next   => (next, 0)
  | .failed next => (next, 0)
termination_by progressMeasure st

/-- Feed an incoming byte chunk into `RfbClient` (no-op if already in `.error`). -/
def feed (hasPw tls : Bool) (st : RfbState) (chunk : List UInt8) : RfbState :=
  match st.phase with
  | .error => st
  | _      => (drain hasPw tls { st with buf := st.buf ++ chunk }).1

/-- **Theorem 3 (Bounded Loop Termination)**: On ANY finite byte buffer in ANY phase, `drain`
    terminates in at most `progressMeasure st` steps (`≤ 10 * st.buf.length + 9`). -/
theorem drain_terminates_bounded (hasPw tls : Bool) (st : RfbState) :
    (drain hasPw tls st).2 ≤ progressMeasure st := by
  unfold drain
  split
  · rename_i next hstep
    have hdec := step_cont_decreases_measure hasPw tls st next hstep
    have ih := drain_terminates_bounded hasPw tls next
    simp only []
    omega
  · exact Nat.zero_le _
  · exact Nat.zero_le _
termination_by progressMeasure st

private theorem stepRect_wait_eq {buf : List UInt8} {rem : Nat} {next : RfbState}
    (h : stepRect buf rem = .wait next) :
    next = { phase := .ready (.readingRects rem), buf } := by
  unfold stepRect at h
  by_cases h12 : buf.length < 12
  · simp only [h12, ↓reduceIte] at h; injection h with heq; exact heq.symm
  · simp only [h12, ↓reduceIte] at h
    by_cases hds : (getU32BE buf 8 == RFB_ENC_DESKTOP_SIZE_U32) = true
    · simp only [hds, ↓reduceIte] at h; cases h
    · simp only [hds, ↓reduceIte] at h
      by_cases hcr : (getU32BE buf 8 == RFB_ENC_COPY_RECT) = true
      · simp only [hcr, ↓reduceIte] at h
        by_cases h16 : buf.length < 16
        · simp only [h16, ↓reduceIte] at h; injection h with heq; exact heq.symm
        · simp only [h16, ↓reduceIte] at h; cases h
      · simp only [hcr, ↓reduceIte] at h
        by_cases hraw : (getU32BE buf 8 == RFB_ENC_RAW) = true
        · simp only [hraw, ↓reduceIte] at h
          by_cases hn : buf.length < 12 + getU16BE buf 4 * getU16BE buf 6 * 4
          · simp only [hn, ↓reduceIte] at h; injection h with heq; exact heq.symm
          · simp only [hn, ↓reduceIte] at h; cases h
        · simp only [hraw, ↓reduceIte] at h
          by_cases hzrle : (getU32BE buf 8 == RFB_ENC_ZRLE) = true
          · simp only [hzrle, ↓reduceIte] at h
            by_cases h16 : buf.length < 16
            · simp only [h16, ↓reduceIte] at h; injection h with heq; exact heq.symm
            · simp only [h16, ↓reduceIte] at h
              by_cases hn : buf.length < 16 + getU32BE buf 12
              · simp only [hn, ↓reduceIte] at h; injection h with heq; exact heq.symm
              · simp only [hn, ↓reduceIte] at h; cases h
          · simp only [hzrle, ↓reduceIte] at h
            by_cases htight : (getU32BE buf 8 == RFB_ENC_TIGHT) = true
            · simp only [htight, ↓reduceIte] at h
              by_cases h13 : buf.length < 13
              · simp only [h13, ↓reduceIte] at h; injection h with heq; exact heq.symm
              · simp only [h13, ↓reduceIte] at h
                by_cases hn : buf.length < 13 + (buf.getD 12 0).toNat
                · simp only [hn, ↓reduceIte] at h; injection h with heq; exact heq.symm
                · simp only [hn, ↓reduceIte] at h; cases h
            · simp only [htight, ↓reduceIte] at h; cases h

private theorem stepServerMessage_wait_eq {buf : List UInt8} {fb : FbUpdateState} {next : RfbState}
    (h : stepServerMessage buf fb = .wait next) :
    next = { phase := .ready fb, buf } := by
  cases fb with
  | readingRects rem => exact stepRect_wait_eq h
  | idle =>
      cases buf with
      | nil => unfold stepServerMessage at h; injection h with heq; exact heq.symm
      | cons b bs =>
          unfold stepServerMessage at h; dsimp only at h
          match hm : b.toNat with
          | 0 =>
              rw [hm] at h; dsimp only at h
              split at h
              · injection h with heq; exact heq.symm
              · cases h
          | 1 =>
              rw [hm] at h; dsimp only at h
              split at h
              · injection h with heq; exact heq.symm
              · split at h
                · injection h with heq; exact heq.symm
                · cases h
          | 2 => rw [hm] at h; cases h
          | 3 =>
              rw [hm] at h; dsimp only at h
              split at h
              · injection h with heq; exact heq.symm
              · split at h
                · injection h with heq; exact heq.symm
                · cases h
          | _ + 4 => rw [hm] at h; cases h

private theorem stepRect_failed_error {buf : List UInt8} {rem : Nat} {next : RfbState}
    (h : stepRect buf rem = .failed next) :
    next.phase = .error := by
  unfold stepRect at h
  by_cases h12 : buf.length < 12
  · simp only [h12, ↓reduceIte] at h; cases h
  · simp only [h12, ↓reduceIte] at h
    by_cases hds : (getU32BE buf 8 == RFB_ENC_DESKTOP_SIZE_U32) = true
    · simp only [hds, ↓reduceIte] at h; cases h
    · simp only [hds, ↓reduceIte] at h
      by_cases hcr : (getU32BE buf 8 == RFB_ENC_COPY_RECT) = true
      · simp only [hcr, ↓reduceIte] at h
        by_cases h16 : buf.length < 16 <;> simp only [h16, ↓reduceIte] at h <;> cases h
      · simp only [hcr, ↓reduceIte] at h
        by_cases hraw : (getU32BE buf 8 == RFB_ENC_RAW) = true
        · simp only [hraw, ↓reduceIte] at h
          by_cases hn : buf.length < 12 + getU16BE buf 4 * getU16BE buf 6 * 4 <;>
            simp only [hn, ↓reduceIte] at h <;> cases h
        · simp only [hraw, ↓reduceIte] at h
          by_cases hzrle : (getU32BE buf 8 == RFB_ENC_ZRLE) = true
          · simp only [hzrle, ↓reduceIte] at h
            by_cases h16 : buf.length < 16
            · simp only [h16, ↓reduceIte] at h; cases h
            · simp only [h16, ↓reduceIte] at h
              by_cases hn : buf.length < 16 + getU32BE buf 12 <;>
                simp only [hn, ↓reduceIte] at h <;> cases h
          · simp only [hzrle, ↓reduceIte] at h
            by_cases htight : (getU32BE buf 8 == RFB_ENC_TIGHT) = true
            · simp only [htight, ↓reduceIte] at h
              by_cases h13 : buf.length < 13
              · simp only [h13, ↓reduceIte] at h; cases h
              · simp only [h13, ↓reduceIte] at h
                by_cases hn : buf.length < 13 + (buf.getD 12 0).toNat <;>
                  simp only [hn, ↓reduceIte] at h <;> cases h
            · simp only [htight, ↓reduceIte] at h
              injection h with heq; subst heq; rfl

private theorem stepServerMessage_failed_error {buf : List UInt8} {fb : FbUpdateState} {next : RfbState}
    (h : stepServerMessage buf fb = .failed next) :
    next.phase = .error := by
  cases fb with
  | readingRects rem => exact stepRect_failed_error h
  | idle =>
      cases buf with
      | nil => cases h
      | cons b bs =>
          unfold stepServerMessage at h; dsimp only at h
          match hm : b.toNat with
          | 0 => rw [hm] at h; dsimp only at h; split at h <;> cases h
          | 1 =>
              rw [hm] at h; dsimp only at h
              split at h
              · cases h
              · split at h <;> cases h
          | 2 => rw [hm] at h; cases h
          | 3 =>
              rw [hm] at h; dsimp only at h
              split at h
              · cases h
              · split at h <;> cases h
          | _ + 4 => rw [hm] at h; injection h with heq; subst heq; rfl

private theorem step_wait_quiescent (hasPw tls : Bool) (st next : RfbState)
    (hwait : step hasPw tls st = .wait next) :
    ∀ nxt, step hasPw tls next ≠ .cont nxt := by
  intro nxt hcont
  cases hp : st.phase with
  | serverVersion =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
      · split at h <;> cases h
  | securityTypes minor =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · split at h
        · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
        · split at h
          · cases h
          · split at h <;> cases h
      · split at h
        · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
        · split at h
          · split at h
            · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
            · split at h
              · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
              · cases h
          · split at h
            · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
            · split at h
              · cases h
              · split at h
                · cases h
                · split at h
                  · cases h
                  · split at h <;> cases h
  | vencryptVersion =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
      · cases h
  | vencryptSubtypes =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
      · split at h
        · cases h
        · split at h
          · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
          · split at h
            · cases h
            · split at h
              · cases h
              · split at h <;> cases h
  | vencryptAck sub =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
      · split at h
        · injection h with heq; subst heq; simp [step] at hcont
        · cases h
  | vencryptTls sub =>
      have h := hwait; unfold step at h; rw [hp] at h
      injection h with heq; subst heq; simp [step, hp] at hcont
  | awaitingVncChallenge pw =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
      · split at h
        · cases h
        · injection h with heq; subst heq; simp [step] at hcont
  | awaitingVencryptPlain pw =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · cases h
      · injection h with heq; subst heq; simp [step] at hcont
  | securityResult minor =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
      · split at h
        · cases h
        · split at h
          · split at h
            · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
            · split at h
              · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
              · cases h
          · cases h
  | serverInit =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      split at h
      · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
      · split at h
        · injection h with heq; subst heq; rw [hwait] at hcont; cases hcont
        · cases h
  | ready fb =>
      have h := hwait; unfold step at h; rw [hp] at h; dsimp only at h
      have hEq : next = st := by
        have h1 := stepServerMessage_wait_eq h
        cases st; simp_all
      subst hEq; rw [hwait] at hcont; cases hcont
  | awaitingPassword =>
      have h := hwait; unfold step at h; rw [hp] at h
      injection h with heq; subst heq; simp [step, hp] at hcont
  | error =>
      have h := hwait; unfold step at h; rw [hp] at h; cases h

private theorem step_failed_is_error (hasPw tls : Bool) (st next : RfbState)
    (hfail : step hasPw tls st = .failed next) :
    next.phase = .error := by
  cases hp : st.phase with
  | serverVersion =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      split at hfail
      · cases hfail
      · split at hfail
        · cases hfail
        · injection hfail with heq; subst heq; rfl
  | securityTypes minor =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      split at hfail
      · split at hfail
        · cases hfail
        · split at hfail
          · cases hfail
          · split at hfail
            · cases hfail
            · injection hfail with heq; subst heq; rfl
      · split at hfail
        · cases hfail
        · split at hfail
          · split at hfail
            · cases hfail
            · split at hfail
              · cases hfail
              · injection hfail with heq; subst heq; rfl
          · split at hfail
            · cases hfail
            · split at hfail
              · cases hfail
              · split at hfail
                · cases hfail
                · split at hfail
                  · cases hfail
                  · split at hfail
                    · cases hfail
                    · injection hfail with heq; subst heq; rfl
  | vencryptVersion =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      split at hfail <;> cases hfail
  | vencryptSubtypes =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      split at hfail
      · cases hfail
      · split at hfail
        · injection hfail with heq; subst heq; rfl
        · split at hfail
          · cases hfail
          · split at hfail
            · injection hfail with heq; subst heq; rfl
            · split at hfail
              · cases hfail
              · split at hfail
                · cases hfail
                · injection hfail with heq; subst heq; rfl
  | vencryptAck sub =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      split at hfail
      · cases hfail
      · split at hfail
        · cases hfail
        · injection hfail with heq; subst heq; rfl
  | vencryptTls _ => unfold step at hfail; rw [hp] at hfail; cases hfail
  | awaitingVncChallenge _ =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      split at hfail
      · cases hfail
      · split at hfail <;> cases hfail
  | awaitingVencryptPlain _ =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      split at hfail <;> cases hfail
  | securityResult minor =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      split at hfail
      · cases hfail
      · split at hfail
        · cases hfail
        · split at hfail
          · split at hfail
            · cases hfail
            · split at hfail
              · cases hfail
              · injection hfail with heq; subst heq; rfl
          · injection hfail with heq; subst heq; rfl
  | serverInit =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      split at hfail
      · cases hfail
      · split at hfail <;> cases hfail
  | ready fb =>
      unfold step at hfail; rw [hp] at hfail; dsimp only at hfail
      exact stepServerMessage_failed_error hfail
  | awaitingPassword => unfold step at hfail; rw [hp] at hfail; cases hfail
  | error => unfold step at hfail; rw [hp] at hfail; injection hfail with heq; subst heq; exact hp

/-- **Theorem 4 (Quiescence Upon Termination)**: When `drain` returns `fin`, `fin` is quiescent
    (its next `step` will NOT return `.cont` — it is either waiting for more input/TLS/password
    or in `.error`). -/
theorem drain_reaches_quiescent (hasPw tls : Bool) (st : RfbState) :
    ∀ next, step hasPw tls (drain hasPw tls st).1 ≠ .cont next := by
  unfold drain
  split
  · rename_i mid hstep
    have _ : progressMeasure mid < progressMeasure st :=
      step_cont_decreases_measure hasPw tls st mid hstep
    exact drain_reaches_quiescent hasPw tls mid
  · rename_i next hwait
    exact step_wait_quiescent hasPw tls st next hwait
  · rename_i next hfail
    intro nxt hcont
    have herr := step_failed_is_error hasPw tls st next hfail
    simp only [step, herr] at hcont
    cases hcont
termination_by progressMeasure st

/-- **Theorem 5 (Error Phase Absorption)**: Once the RFB parser enters `.error`, `step` always
    returns `.failed` and `feed` never leaves `.error` on any future input chunk. -/
theorem error_is_absorbing (hasPw tls : Bool) (st : RfbState) (chunk : List UInt8)
    (herr : st.phase = .error) :
    step hasPw tls st = .failed st ∧
    feed hasPw tls st chunk = st := by
  refine ⟨?_, ?_⟩
  · unfold step; rw [herr]
  · unfold feed; rw [herr]

/-- **Theorem 6 (Input Gated on Ready)**: Pointer, keyboard, and clipboard messages are permitted
    if and only if the client has completed handshake & initialization and reached `.ready`. -/
theorem input_gated_on_ready (p : RfbPhase) :
    canSendInput p = true ↔ ∃ fb, p = .ready fb := by
  cases p <;> simp [canSendInput]

end QuttyFormal.RfbFraming
