/-!
# Formal Verification of Qutty's Window/PTY Ownership Bijections & Sandbox Retirement

Machine-checked Lean 4 proofs (zero `sorry`, zero custom axioms) of the host-side workspace
registry and atomic cross-window tile mover (`desktop/workspace-host.ts` & `desktop/tile-move.ts`):

- **Window ↔ Workspace Bijection**: `byWindow w = some ws ↔ wsExists ws ∧ wsWindow ws = some w`.
  No two windows can simultaneously own the same workspace, and no window can point to a dead
  workspace.
- **PTY ↔ Workspace Bijection**: `ptyOwner p = some ws ↔ wsExists ws ∧ wsPtys ws p = true`.
  Every live PTY has a unique owning workspace; moving a PTY (`movePty`) atomically transfers
  ownership from source to destination while preserving `origin`.
- **Origin Accounting (Zero Leaks)**: `(origin p).isSome ↔ (ptyOwner p).isSome`. No dead PTY ever
  retains an `origin` entry.
- **Sandbox Retirement Safety**: a retiring sandbox's container is NEVER marked `retired` while any
  live PTY with that `origin` still runs anywhere in another workspace.
- **Sandbox Retirement Termination**: once every emigrated PTY from a retiring sandbox exits via
  `removePty`, the emigrant count strictly decreases to `0` and retirement completes (`retiring ws = false`,
  `retired ws = true`, and zero `origin` entries remain pointing to `ws`).
-/

namespace QuttyFormal.OwnershipBijection

abbrev WinId := Nat
abbrev WsId  := Nat
abbrev PtyId := Nat

/-- Host-side `WorkspaceRegistry` state mirroring `desktop/workspace-host.ts`. -/
structure Registry where
  wsExists : WsId → Bool
  wsWindow : WsId → Option WinId
  byWindow : WinId → Option WsId
  wsPtys   : WsId → PtyId → Bool
  ptyOwner : PtyId → Option WsId
  origin   : PtyId → Option WsId
  livePtys : List PtyId
  retiring : WsId → Bool
  retired  : WsId → Bool

/-- Actions on `WorkspaceRegistry` & `TileMover`. -/
inductive RegAction where
  | attachWindow (w : WinId) (ws : WsId)
  | detachWindow (w : WinId)
  | spawnPty (ws : WsId) (p : PtyId)
  | movePty (p : PtyId) (toWs : WsId)
  | removePty (p : PtyId)
  | endWorkspace (ws : WsId)
  deriving DecidableEq, Repr

/-- Initial empty registry. -/
def Registry.empty : Registry :=
  { wsExists := fun _ => false
  , wsWindow := fun _ => none
  , byWindow := fun _ => none
  , wsPtys   := fun _ _ => false
  , ptyOwner := fun _ => none
  , origin   := fun _ => none
  , livePtys := []
  , retiring := fun _ => false
  , retired  := fun _ => false }

/-- Live PTYs that started in sandbox `ws` (their `origin` is `some ws`). -/
def emigrants (st : Registry) (ws : WsId) : List PtyId :=
  st.livePtys.filter (fun p => st.origin p == some ws)

/-- Whether any live PTY still uses sandbox `ws`. -/
def hasLiveOrigin (livePtys : List PtyId) (origin : PtyId → Option WsId) (ws : WsId) : Bool :=
  livePtys.any (fun p => origin p == some ws)

/-- Core bijection & sandbox-retirement well-formedness invariant (`Registry.WF`). -/
structure Registry.WF (st : Registry) : Prop where
  liveNodup       : st.livePtys.Nodup
  liveSpec        : ∀ p, p ∈ st.livePtys ↔ (st.ptyOwner p).isSome = true
  winBijFwd       : ∀ w ws, st.byWindow w = some ws → st.wsExists ws = true ∧ st.wsWindow ws = some w
  winBijBwd       : ∀ ws w, st.wsExists ws = true → st.wsWindow ws = some w → st.byWindow w = some ws
  deadWsNoWin     : ∀ ws, st.wsExists ws = false → st.wsWindow ws = none
  ptyBijFwd       : ∀ p ws, st.ptyOwner p = some ws → st.wsExists ws = true ∧ st.wsPtys ws p = true
  ptyBijBwd       : ∀ ws p, st.wsExists ws = true → st.wsPtys ws p = true → st.ptyOwner p = some ws
  deadWsNoPtys    : ∀ ws p, st.wsExists ws = false → st.wsPtys ws p = false
  originLive      : ∀ p, (st.origin p).isSome = true ↔ (st.ptyOwner p).isSome = true
  retiringDead    : ∀ ws, st.retiring ws = true → st.wsExists ws = false
  retiringHasOrig : ∀ ws, st.retiring ws = true → ∃ p ∈ st.livePtys, st.origin p = some ws
  retiredDead     : ∀ ws, st.retired ws = true → st.wsExists ws = false
  retiredNotRetir : ∀ ws, st.retired ws = true → st.retiring ws = false
  retiredSafe     : ∀ ws, st.retired ws = true → ∀ p, st.origin p ≠ some ws

/-! ## Operations -/

/-- Attach window `w` to workspace `ws` (creating `ws` if new and not ended/retiring).
    Mirrors `WorkspaceRegistry.join` in `desktop/workspace-host.ts`. -/
def attachWindow (st : Registry) (w : WinId) (ws : WsId) : Registry :=
  if st.retiring ws || st.retired ws then st
  else
    let prevWs := st.byWindow w
    let prevWin := st.wsWindow ws
    let wsExists' := fun x => if x == ws then true else st.wsExists x
    let wsWindow' := fun x =>
      if x == ws then some w
      else if prevWs == some x then none
      else st.wsWindow x
    let byWindow' := fun y =>
      if y == w then some ws
      else if prevWin == some y then none
      else st.byWindow y
    { st with wsExists := wsExists', wsWindow := wsWindow', byWindow := byWindow' }

/-- Detach window `w` from its workspace (keeping the workspace alive detached if it holds PTYs). -/
def detachWindow (st : Registry) (w : WinId) : Registry :=
  match st.byWindow w with
  | none => st
  | some ws =>
      let hasPtys := st.livePtys.any (fun p => st.ptyOwner p == some ws)
      let wsExists' := fun x => if x == ws then hasPtys else st.wsExists x
      let wsWindow' := fun x => if x == ws then none else st.wsWindow x
      let byWindow' := fun y => if y == w then none else st.byWindow y
      { st with wsExists := wsExists', wsWindow := wsWindow', byWindow := byWindow' }

/-- Spawn a fresh PTY `p` in existing workspace `ws` (`addPty` in `desktop/workspace-host.ts`). -/
def spawnPty (st : Registry) (ws : WsId) (p : PtyId) : Registry :=
  if st.wsExists ws && (st.ptyOwner p).isNone then
    { st with
      wsPtys   := fun x q => if x == ws && q == p then true else st.wsPtys x q
      ptyOwner := fun q => if q == p then some ws else st.ptyOwner q
      origin   := fun q => if q == p then some ws else st.origin q
      livePtys := p :: st.livePtys }
  else st

/-- Atomically move PTY `p` from its current workspace to `toWs`, preserving its sandbox `origin`
    (`movePty` in `desktop/workspace-host.ts` / `TileMover.move` in `desktop/tile-move.ts`). -/
def movePty (st : Registry) (p : PtyId) (toWs : WsId) : Registry :=
  match st.ptyOwner p with
  | none => st
  | some fromWs =>
      if !st.wsExists toWs || fromWs == toWs then st
      else
        { st with
          wsPtys := fun x q =>
            if q == p then
              if x == toWs then true
              else if x == fromWs then false
              else st.wsPtys x q
            else st.wsPtys x q
          ptyOwner := fun q => if q == p then some toWs else st.ptyOwner q }

/-- Remove PTY `p` and retire its `origin` sandbox if it was retiring and had no other emigrants
    (`removePty` + `#retireIfDone` in `desktop/workspace-host.ts`). -/
def removePty (st : Registry) (p : PtyId) : Registry :=
  match st.ptyOwner p with
  | none => st
  | some _ =>
      let live' := st.livePtys.filter (· != p)
      let ptyOwner' := fun q => if q == p then none else st.ptyOwner q
      let wsPtys' := fun x q => if q == p then false else st.wsPtys x q
      let origin' := fun q => if q == p then none else st.origin q
      let retiring' := fun x => st.retiring x && hasLiveOrigin live' origin' x
      let retired' := fun x => st.retired x || (st.retiring x && !hasLiveOrigin live' origin' x)
      { st with
        wsPtys   := wsPtys'
        ptyOwner := ptyOwner'
        origin   := origin'
        livePtys := live'
        retiring := retiring'
        retired  := retired' }

/-- End workspace `ws`: kill all PTYs owned by `ws`, release its window, and either retire its
    sandbox immediately (if no emigrated PTYs remain) or mark it `retiring` until they exit
    (`end` in `desktop/workspace-host.ts`). Also checks any other retiring sandbox whose last
    emigrant was living in `ws`. -/
def endWorkspace (st : Registry) (ws : WsId) : Registry :=
  if !st.wsExists ws then st
  else
    let killed (q : PtyId) : Bool := st.ptyOwner q == some ws
    let live' := st.livePtys.filter (fun q => !killed q)
    let wsExists' := fun x => if x == ws then false else st.wsExists x
    let wsWindow' := fun x => if x == ws then none else st.wsWindow x
    let byWindow' := fun y => if st.wsWindow ws == some y then none else st.byWindow y
    let wsPtys' := fun x q => if x == ws then false else st.wsPtys x q
    let ptyOwner' := fun q => if killed q then none else st.ptyOwner q
    let origin' := fun q => if killed q then none else st.origin q
    let wasRetiringOrEnded := fun x => st.retiring x || (x == ws)
    let retiring' := fun x => wasRetiringOrEnded x && hasLiveOrigin live' origin' x
    let retired' := fun x => st.retired x || (wasRetiringOrEnded x && !hasLiveOrigin live' origin' x)
    { wsExists := wsExists'
    , wsWindow := wsWindow'
    , byWindow := byWindow'
    , wsPtys   := wsPtys'
    , ptyOwner := ptyOwner'
    , origin   := origin'
    , livePtys := live'
    , retiring := retiring'
    , retired  := retired' }

/-- Single-step transition on `Registry`. -/
def step (st : Registry) : RegAction → Registry
  | .attachWindow w ws => attachWindow st w ws
  | .detachWindow w    => detachWindow st w
  | .spawnPty ws p     => spawnPty st ws p
  | .movePty p toWs    => movePty st p toWs
  | .removePty p       => removePty st p
  | .endWorkspace ws   => endWorkspace st ws

/-- Execute an arbitrary sequence of registry actions. -/
def stepMany (st : Registry) (acts : List RegAction) : Registry :=
  acts.foldl step st

/-! ## Helper Lemmas -/

private theorem hasLiveOrigin_iff {live : List PtyId} {orig : PtyId → Option WsId} {ws : WsId} :
    hasLiveOrigin live orig ws = true ↔ ∃ p ∈ live, orig p = some ws := by
  unfold hasLiveOrigin
  simp [List.any_eq_true]

private theorem hasLiveOrigin_false_iff {live : List PtyId} {orig : PtyId → Option WsId} {ws : WsId} :
    hasLiveOrigin live orig ws = false ↔ ∀ p ∈ live, orig p ≠ some ws := by
  constructor
  · intro hf p hp heq
    have ht : hasLiveOrigin live orig ws = true := hasLiveOrigin_iff.mpr ⟨p, hp, heq⟩
    rw [hf] at ht; cases ht
  · intro hall
    cases h : hasLiveOrigin live orig ws
    · rfl
    · exfalso
      rcases hasLiveOrigin_iff.mp h with ⟨p, hp, heq⟩
      exact hall p hp heq

/-! ## Headline Theorems -/

/-- **Theorem 1**: The empty registry satisfies `Registry.WF`. -/
theorem empty_wf : Registry.empty.WF := by
  refine ⟨List.nodup_nil, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
  · intro p; simp [Registry.empty]
  · intro w ws h; simp [Registry.empty] at h
  · intro ws w h; simp [Registry.empty] at h
  · intro ws _; rfl
  · intro p ws h; simp [Registry.empty] at h
  · intro ws p h; simp [Registry.empty] at h
  · intro ws p _; rfl
  · intro p; simp [Registry.empty]
  · intro ws h; simp [Registry.empty] at h
  · intro ws h; simp [Registry.empty] at h
  · intro ws h; simp [Registry.empty] at h
  · intro ws h; simp [Registry.empty] at h
  · intro ws h; simp [Registry.empty] at h

/-- **Theorem 2**: `attachWindow` preserves `Registry.WF`. -/
theorem attachWindow_preserves_wf (st : Registry) (h : st.WF) (w : WinId) (ws : WsId) :
    (attachWindow st w ws).WF := by
  unfold attachWindow
  by_cases hblock : st.retiring ws || st.retired ws
  · simp only [hblock, ↓reduceIte]; exact h
  · simp only [hblock, Bool.false_eq_true, ↓reduceIte]
    have hnotRetir : st.retiring ws = false := by
      cases hr : st.retiring ws
      · rfl
      · simp [hr] at hblock
    have hnotRetired : st.retired ws = false := by
      cases hr : st.retired ws
      · rfl
      · simp [hr] at hblock
    refine ⟨h.liveNodup, h.liveSpec, ?_, ?_, ?_, ?_, ?_, ?_, h.originLive, ?_, h.retiringHasOrig, ?_, h.retiredNotRetir, h.retiredSafe⟩
    · -- winBijFwd
      intro y x hby
      by_cases hyw : y = w
      · subst hyw
        simp only [beq_self_eq_true, ↓reduceIte, Option.some.injEq] at hby
        subst hby
        simp
      · have hyf : (y == w) = false := beq_false_of_ne hyw
        simp only [hyf, Bool.false_eq_true, ↓reduceIte] at hby
        by_cases hpw : st.wsWindow ws = some y
        · simp [hpw] at hby
        · have hpwf : (st.wsWindow ws == some y) = false := beq_false_of_ne hpw
          simp only [hpwf, Bool.false_eq_true, ↓reduceIte] at hby
          have ⟨hex, hww⟩ := h.winBijFwd y x hby
          have hxne : x ≠ ws := by
            intro hxeq; subst hxeq; exact hpw hww
          have hxws : (x == ws) = false := beq_false_of_ne hxne
          have hprevNe : (st.byWindow w == some x) = false := by
            cases hp : (st.byWindow w == some x)
            · rfl
            · exfalso
              have hbw := beq_iff_eq.mp hp
              have ⟨_, hww2⟩ := h.winBijFwd w x hbw
              rw [hww] at hww2
              injection hww2 with heqw
              exact hyw heqw
          simp [hxws, hex, hprevNe, hww]
    · -- winBijBwd
      intro x y hex hww
      by_cases hxws : x = ws
      · subst hxws
        simp only [beq_self_eq_true, ↓reduceIte, Option.some.injEq] at hww
        subst hww; simp
      · have hxf : (x == ws) = false := beq_false_of_ne hxws
        simp only [hxf, Bool.false_eq_true, ↓reduceIte] at hex hww
        by_cases hp : st.byWindow w = some x
        · simp [hp] at hww
        · have hpf : (st.byWindow w == some x) = false := beq_false_of_ne hp
          simp only [hpf, Bool.false_eq_true, ↓reduceIte] at hww
          have hby := h.winBijBwd x y hex hww
          have hyne : y ≠ w := by
            intro hyw; subst hyw; exact hp hby
          have hpwNe : (st.wsWindow ws == some y) = false := by
            cases hq : (st.wsWindow ws == some y)
            · rfl
            · exfalso
              have hww2 := beq_iff_eq.mp hq
              have hexWs : st.wsExists ws = true := by
                cases he : st.wsExists ws
                · rw [h.deadWsNoWin ws he] at hww2; cases hww2
                · rfl
              have hby2 := h.winBijBwd ws y hexWs hww2
              rw [hby] at hby2
              injection hby2 with heqx
              exact hxws heqx
          simp [beq_false_of_ne hyne, hpwNe, hby]
    · -- deadWsNoWin
      intro x hdead
      by_cases hxws : x = ws
      · subst hxws; simp at hdead
      · have hxf : (x == ws) = false := beq_false_of_ne hxws
        simp only [hxf, Bool.false_eq_true, ↓reduceIte] at hdead ⊢
        by_cases hp : st.byWindow w == some x
        · simp [hp]
        · simp only [hp, Bool.false_eq_true, ↓reduceIte]
          exact h.deadWsNoWin x hdead
    · -- ptyBijFwd
      intro p x hp
      have ⟨hex, hwp⟩ := h.ptyBijFwd p x hp
      by_cases hxws : x = ws
      · subst hxws; simp [hwp]
      · simp [beq_false_of_ne hxws, hex, hwp]
    · -- ptyBijBwd
      intro x p hex hwp
      by_cases hxws : x = ws
      · subst hxws
        cases he : st.wsExists x
        · rw [h.deadWsNoPtys x p he] at hwp; cases hwp
        · exact h.ptyBijBwd x p he hwp
      · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hex
        exact h.ptyBijBwd x p hex hwp
    · -- deadWsNoPtys
      intro x p hdead
      by_cases hxws : x = ws
      · subst hxws; simp at hdead
      · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hdead
        exact h.deadWsNoPtys x p hdead
    · -- retiringDead
      intro x hr
      by_cases hxws : x = ws
      · subst hxws; rw [hnotRetir] at hr; cases hr
      · simp [beq_false_of_ne hxws, h.retiringDead x hr]
    · -- retiredDead
      intro x hr
      by_cases hxws : x = ws
      · subst hxws; rw [hnotRetired] at hr; cases hr
      · simp [beq_false_of_ne hxws, h.retiredDead x hr]

/-- **Theorem 3**: `detachWindow` preserves `Registry.WF`. -/
theorem detachWindow_preserves_wf (st : Registry) (h : st.WF) (w : WinId) :
    (detachWindow st w).WF := by
  unfold detachWindow
  cases hbw : st.byWindow w with
  | none => exact h
  | some ws =>
      dsimp only
      have ⟨hexWs, hwwWs⟩ := h.winBijFwd w ws hbw
      let hasPtys := st.livePtys.any (fun p => st.ptyOwner p == some ws)
      refine ⟨h.liveNodup, h.liveSpec, ?_, ?_, ?_, ?_, ?_, ?_, h.originLive, ?_, h.retiringHasOrig, ?_, h.retiredNotRetir, h.retiredSafe⟩
      · -- winBijFwd
        intro y x hby
        by_cases hyw : y = w
        · subst hyw; simp at hby
        · simp only [beq_false_of_ne hyw, Bool.false_eq_true, ↓reduceIte] at hby
          have ⟨hex, hww⟩ := h.winBijFwd y x hby
          have hxne : x ≠ ws := by
            intro heq; subst heq; rw [hwwWs] at hww; injection hww with hw; exact hyw hw.symm
          simp [beq_false_of_ne hxne, hex, hww]
      · -- winBijBwd
        intro x y hex hww
        by_cases hxws : x = ws
        · subst hxws; simp at hww
        · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hex hww
          have hby := h.winBijBwd x y hex hww
          have hyne : y ≠ w := by
            intro hyw; subst hyw; rw [hbw] at hby; injection hby with hx; exact hxws hx.symm
          simp [beq_false_of_ne hyne, hby]
      · -- deadWsNoWin
        intro x hdead
        by_cases hxws : x = ws
        · subst hxws; simp
        · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hdead ⊢
          exact h.deadWsNoWin x hdead
      · -- ptyBijFwd
        intro p x hp
        dsimp only at hp ⊢
        have ⟨hex, hwp⟩ := h.ptyBijFwd p x hp
        by_cases hxws : x = ws
        · subst hxws
          have hhas : hasPtys = true := by
            apply List.any_eq_true.mpr
            refine ⟨p, (h.liveSpec p).mpr (by simp [hp]), by simp [hp]⟩
          simp [hasPtys] at hhas
          simp [hhas, hwp]
        · simp [beq_false_of_ne hxws, hex, hwp]
      · -- ptyBijBwd
        intro x p hex hwp
        dsimp only at hex hwp ⊢
        by_cases hxws : x = ws
        · subst hxws; exact h.ptyBijBwd x p hexWs hwp
        · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hex
          exact h.ptyBijBwd x p hex hwp
      · -- deadWsNoPtys
        intro x p hdead
        dsimp only at hdead ⊢
        by_cases hxws : x = ws
        · subst hxws
          simp only [beq_self_eq_true, ↓reduceIte] at hdead
          cases hwp : st.wsPtys x p
          · rfl
          · exfalso
            have hp := h.ptyBijBwd x p hexWs hwp
            have hhas : st.livePtys.any (fun q => st.ptyOwner q == some x) = true := by
              apply List.any_eq_true.mpr
              refine ⟨p, (h.liveSpec p).mpr (by simp [hp]), by simp [hp]⟩
            rw [hdead] at hhas; cases hhas
        · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hdead
          exact h.deadWsNoPtys x p hdead
      · -- retiringDead
        intro x hr
        have hxne : x ≠ ws := by
          intro heq; subst heq; rw [h.retiringDead x hr] at hexWs; cases hexWs
        simp [beq_false_of_ne hxne, h.retiringDead x hr]
      · -- retiredDead
        intro x hr
        have hxne : x ≠ ws := by
          intro heq; subst heq; rw [h.retiredDead x hr] at hexWs; cases hexWs
        simp [beq_false_of_ne hxne, h.retiredDead x hr]

/-- **Theorem 4**: `spawnPty` preserves `Registry.WF`. -/
theorem spawnPty_preserves_wf (st : Registry) (h : st.WF) (ws : WsId) (p : PtyId) :
    (spawnPty st ws p).WF := by
  unfold spawnPty
  by_cases hcond : st.wsExists ws && (st.ptyOwner p).isNone
  · simp only [hcond, ↓reduceIte]
    have ⟨hexWs, hnone⟩ := Bool.and_eq_true_iff.mp hcond
    have hpNone : st.ptyOwner p = none := Option.isNone_iff_eq_none.mp hnone
    have hpNotLive : p ∉ st.livePtys := by
      intro hm; have hs := (h.liveSpec p).mp hm; simp [hpNone] at hs
    refine ⟨List.nodup_cons.mpr ⟨hpNotLive, h.liveNodup⟩, ?_, h.winBijFwd, h.winBijBwd, h.deadWsNoWin, ?_, ?_, ?_, ?_, h.retiringDead, ?_, h.retiredDead, h.retiredNotRetir, ?_⟩
    · -- liveSpec
      intro q
      simp only [List.mem_cons]
      by_cases hqp : q = p
      · subst hqp; simp
      · simp [hqp, beq_false_of_ne hqp, h.liveSpec q]
    · -- ptyBijFwd
      intro q x hq
      by_cases hqp : q = p
      · subst hqp
        simp only [beq_self_eq_true, ↓reduceIte, Option.some.injEq] at hq
        subst hq; simp [hexWs]
      · simp only [beq_false_of_ne hqp, Bool.false_eq_true, ↓reduceIte] at hq
        have ⟨hex, hwp⟩ := h.ptyBijFwd q x hq
        simp [beq_false_of_ne hqp, hex, hwp]
    · -- ptyBijBwd
      intro x q hex hwp
      by_cases hqp : q = p
      · subst hqp
        by_cases hxws : x = ws
        · subst hxws; simp
        · simp only [beq_false_of_ne hxws, Bool.false_and, Bool.false_eq_true, ↓reduceIte] at hwp
          have hown := h.ptyBijBwd x q hex hwp
          rw [hpNone] at hown; cases hown
      · simp only [beq_false_of_ne hqp, Bool.and_false, Bool.false_eq_true, ↓reduceIte] at hwp ⊢
        exact h.ptyBijBwd x q hex hwp
    · -- deadWsNoPtys
      intro x q hdead
      have hxne : x ≠ ws := by intro heq; subst heq; rw [hdead] at hexWs; cases hexWs
      simp [beq_false_of_ne hxne, h.deadWsNoPtys x q hdead]
    · -- originLive
      intro q
      by_cases hqp : q = p
      · subst hqp; simp
      · simp [beq_false_of_ne hqp, h.originLive q]
    · -- retiringHasOrig
      intro x hr
      rcases h.retiringHasOrig x hr with ⟨q, hqLive, hqOrig⟩
      have hne : q ≠ p := by intro heq; subst heq; exact hpNotLive hqLive
      exact ⟨q, List.mem_cons_of_mem p hqLive, by simp [beq_false_of_ne hne, hqOrig]⟩
    · -- retiredSafe
      intro x hr q
      by_cases hqp : q = p
      · subst hqp
        simp only [beq_self_eq_true, ↓reduceIte, ne_eq, Option.some.injEq]
        intro heq; subst heq; rw [h.retiredDead ws hr] at hexWs; cases hexWs
      · simp only [beq_false_of_ne hqp, Bool.false_eq_true, ↓reduceIte]
        exact h.retiredSafe x hr q
  · simp only [hcond, Bool.false_eq_true, ↓reduceIte]; exact h

/-- **Theorem 5**: `movePty` preserves `Registry.WF`. -/
theorem movePty_preserves_wf (st : Registry) (h : st.WF) (p : PtyId) (toWs : WsId) :
    (movePty st p toWs).WF := by
  unfold movePty
  cases hown : st.ptyOwner p with
  | none => exact h
  | some fromWs =>
      dsimp only
      by_cases hskip : !st.wsExists toWs || fromWs == toWs
      · simp only [hskip, ↓reduceIte]; exact h
      · simp only [hskip, Bool.false_eq_true, ↓reduceIte]
        have hexTo : st.wsExists toWs = true := by
          cases he : st.wsExists toWs
          · simp [he] at hskip
          · rfl
        have hneWs : fromWs ≠ toWs := by
          intro heq; subst heq; simp at hskip
        refine ⟨h.liveNodup, ?_, h.winBijFwd, h.winBijBwd, h.deadWsNoWin, ?_, ?_, ?_, ?_, h.retiringDead, h.retiringHasOrig, h.retiredDead, h.retiredNotRetir, h.retiredSafe⟩
        · -- liveSpec
          intro q
          by_cases hqp : q = p
          · subst hqp; simp [h.liveSpec q, hown]
          · simp [beq_false_of_ne hqp, h.liveSpec q]
        · -- ptyBijFwd
          intro q x hq
          by_cases hqp : q = p
          · subst hqp
            simp only [beq_self_eq_true, ↓reduceIte, Option.some.injEq] at hq
            subst hq; simp [hexTo]
          · simp only [beq_false_of_ne hqp, Bool.false_eq_true, ↓reduceIte] at hq ⊢
            exact h.ptyBijFwd q x hq
        · -- ptyBijBwd
          intro x q hex hwp
          by_cases hqp : q = p
          · subst hqp
            simp only [beq_self_eq_true, ↓reduceIte] at hwp ⊢
            by_cases hxto : x = toWs
            · subst hxto; rfl
            · simp only [beq_false_of_ne hxto, Bool.false_eq_true, ↓reduceIte] at hwp
              by_cases hxfr : x = fromWs
              · subst hxfr; simp at hwp
              · simp only [beq_false_of_ne hxfr, Bool.false_eq_true, ↓reduceIte] at hwp
                have hown2 := h.ptyBijBwd x q hex hwp
                rw [hown] at hown2
                injection hown2 with hEq
                exact absurd hEq.symm hxfr
          · simp only [beq_false_of_ne hqp, Bool.false_eq_true, ↓reduceIte] at hwp ⊢
            exact h.ptyBijBwd x q hex hwp
        · -- deadWsNoPtys
          intro x q hdead
          by_cases hqp : q = p
          · subst hqp
            have hxne : x ≠ toWs := by intro heq; subst heq; rw [hdead] at hexTo; cases hexTo
            simp only [beq_self_eq_true, ↓reduceIte, beq_false_of_ne hxne, Bool.false_eq_true]
            by_cases hxfr : x == fromWs
            · simp [hxfr]
            · simp [hxfr, h.deadWsNoPtys x q hdead]
          · simp [beq_false_of_ne hqp, h.deadWsNoPtys x q hdead]
        · -- originLive
          intro q
          by_cases hqp : q = p
          · subst hqp; simp [h.originLive q, hown]
          · simp [beq_false_of_ne hqp, h.originLive q]

/-- **Theorem 6**: `removePty` preserves `Registry.WF`. -/
theorem removePty_preserves_wf (st : Registry) (h : st.WF) (p : PtyId) :
    (removePty st p).WF := by
  unfold removePty
  cases hown : st.ptyOwner p with
  | none => exact h
  | some ws =>
      dsimp only
      let live' := st.livePtys.filter (· != p)
      let orig' := fun q => if q == p then none else st.origin q
      refine ⟨h.liveNodup.filter _, ?_, h.winBijFwd, h.winBijBwd, h.deadWsNoWin, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
      · -- liveSpec
        intro q
        simp only [live', List.mem_filter, bne_iff_ne, ne_eq]
        by_cases hqp : q = p
        · subst hqp; simp
        · simp [hqp, beq_false_of_ne hqp, h.liveSpec q]
      · -- ptyBijFwd
        intro q x hq
        by_cases hqp : q = p
        · subst hqp; simp at hq
        · simp only [beq_false_of_ne hqp, Bool.false_eq_true, ↓reduceIte] at hq ⊢
          exact h.ptyBijFwd q x hq
      · -- ptyBijBwd
        intro x q hex hwp
        by_cases hqp : q = p
        · subst hqp; simp at hwp
        · simp only [beq_false_of_ne hqp, Bool.false_eq_true, ↓reduceIte] at hwp ⊢
          exact h.ptyBijBwd x q hex hwp
      · -- deadWsNoPtys
        intro x q hdead
        by_cases hqp : q = p
        · subst hqp; simp
        · simp [beq_false_of_ne hqp, h.deadWsNoPtys x q hdead]
      · -- originLive
        intro q
        by_cases hqp : q = p
        · subst hqp; simp
        · simp [beq_false_of_ne hqp, h.originLive q]
      · -- retiringDead
        intro x hr
        exact h.retiringDead x (Bool.and_eq_true_iff.mp hr).1
      · -- retiringHasOrig
        intro x hr
        exact hasLiveOrigin_iff.mp (Bool.and_eq_true_iff.mp hr).2
      · -- retiredDead
        intro x hr
        rcases Bool.or_eq_true_iff.mp hr with hrOld | hrNew
        · exact h.retiredDead x hrOld
        · exact h.retiringDead x (Bool.and_eq_true_iff.mp hrNew).1
      · -- retiredNotRetir
        intro x hr
        dsimp only at hr ⊢
        rcases Bool.or_eq_true_iff.mp hr with hrOld | hrNew
        · simp [h.retiredNotRetir x hrOld]
        · have hnot : (!hasLiveOrigin live' orig' x) = true := (Bool.and_eq_true_iff.mp hrNew).2
          have hno : hasLiveOrigin live' orig' x = false := by
            cases hv : hasLiveOrigin live' orig' x
            · rfl
            · rw [hv] at hnot; cases hnot
          have : (st.retiring x && hasLiveOrigin live' orig' x) = false := by simp [hno]
          exact this
      · -- retiredSafe
        intro x hr q
        dsimp only at hr ⊢
        rcases Bool.or_eq_true_iff.mp hr with hrOld | hrNew
        · by_cases hqp : q = p
          · subst hqp; simp
          · simp only [beq_false_of_ne hqp, Bool.false_eq_true, ↓reduceIte]
            exact h.retiredSafe x hrOld q
        · have hnot : (!hasLiveOrigin live' orig' x) = true := (Bool.and_eq_true_iff.mp hrNew).2
          have hno : ∀ r ∈ live', orig' r ≠ some x :=
            hasLiveOrigin_false_iff.mp (by cases hv : hasLiveOrigin live' orig' x; rfl; rw [hv] at hnot; cases hnot)
          by_cases hqp : q = p
          · subst hqp; simp
          · intro heq
            have hqSome : (st.origin q).isSome = true := by
              simp only [beq_false_of_ne hqp, Bool.false_eq_true, ↓reduceIte] at heq
              simp [heq]
            have hqLive : q ∈ live' := by
              simp only [live', List.mem_filter, bne_iff_ne, ne_eq]
              exact ⟨(h.liveSpec q).mpr ((h.originLive q).mp hqSome), hqp⟩
            exact hno q hqLive heq

/-- **Theorem 7**: `endWorkspace` preserves `Registry.WF`. -/
theorem endWorkspace_preserves_wf (st : Registry) (h : st.WF) (ws : WsId) :
    (endWorkspace st ws).WF := by
  unfold endWorkspace
  by_cases hexWs : st.wsExists ws
  · simp only [hexWs, Bool.not_true, Bool.false_eq_true, ↓reduceIte]
    let killed : PtyId → Bool := fun q => st.ptyOwner q == some ws
    let live' := st.livePtys.filter (fun q => !killed q)
    let orig' := fun q => if killed q then none else st.origin q
    let wasRetir := fun x => st.retiring x || (x == ws)
    refine ⟨h.liveNodup.filter _, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_, ?_⟩
    · -- liveSpec
      intro q
      dsimp only
      simp only [List.mem_filter, Bool.not_eq_true']
      by_cases hk : (st.ptyOwner q == some ws) = true
      · simp [hk]
      · have hkf : (st.ptyOwner q == some ws) = false := Bool.eq_false_iff.mpr hk
        simp [hkf, h.liveSpec q]
    · -- winBijFwd
      intro y x hby
      dsimp only at hby ⊢
      by_cases hww : st.wsWindow ws = some y
      · simp [hww] at hby
      · simp only [beq_false_of_ne hww, Bool.false_eq_true, ↓reduceIte] at hby
        have ⟨hex, hwx⟩ := h.winBijFwd y x hby
        have hxne : x ≠ ws := by intro heq; subst heq; exact hww hwx
        simp [beq_false_of_ne hxne, hex, hwx]
    · -- winBijBwd
      intro x y hex hwx
      dsimp only at hex hwx ⊢
      by_cases hxws : x = ws
      · subst hxws; simp at hex
      · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hex hwx
        have hby := h.winBijBwd x y hex hwx
        have hwwNe : (st.wsWindow ws == some y) = false := by
          cases hq : (st.wsWindow ws == some y)
          · rfl
          · exfalso
            have hby2 := h.winBijBwd ws y hexWs (beq_iff_eq.mp hq)
            rw [hby] at hby2; injection hby2 with hEq; exact hxws hEq
        simp [hwwNe, hby]
    · -- deadWsNoWin
      intro x hdead
      dsimp only at hdead ⊢
      by_cases hxws : x = ws
      · subst hxws; simp
      · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hdead ⊢
        exact h.deadWsNoWin x hdead
    · -- ptyBijFwd
      intro q x hq
      dsimp only at hq ⊢
      by_cases hk : (st.ptyOwner q == some ws) = true
      · simp [hk] at hq
      · have hkf : (st.ptyOwner q == some ws) = false := Bool.eq_false_iff.mpr hk
        simp only [hkf, Bool.false_eq_true, ↓reduceIte] at hq
        have ⟨hex, hwp⟩ := h.ptyBijFwd q x hq
        have hxne : x ≠ ws := by
          intro heq; subst heq
          have : (st.ptyOwner q == some x) = true := beq_iff_eq.mpr hq
          rw [hkf] at this; cases this
        simp [beq_false_of_ne hxne, hex, hwp]
    · -- ptyBijBwd
      intro x q hex hwp
      dsimp only at hex hwp ⊢
      by_cases hxws : x = ws
      · subst hxws; simp at hex
      · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hex hwp
        have hown := h.ptyBijBwd x q hex hwp
        have hkf : (st.ptyOwner q == some ws) = false := by
          rw [hown]; simp [hxws]
        simp [hkf, hown, hxws]
    · -- deadWsNoPtys
      intro x q hdead
      dsimp only at hdead ⊢
      by_cases hxws : x = ws
      · subst hxws; simp
      · simp only [beq_false_of_ne hxws, Bool.false_eq_true, ↓reduceIte] at hdead ⊢
        exact h.deadWsNoPtys x q hdead
    · -- originLive
      intro q
      dsimp only
      by_cases hk : (st.ptyOwner q == some ws) = true
      · simp [hk]
      · have hkf : (st.ptyOwner q == some ws) = false := Bool.eq_false_iff.mpr hk
        simp [hkf, h.originLive q]
    · -- retiringDead
      intro x hr
      dsimp only at hr ⊢
      have hw := (Bool.and_eq_true_iff.mp hr).1
      rcases Bool.or_eq_true_iff.mp hw with hrOld | hxws
      · have hxne : x ≠ ws := by
          intro heq; subst heq; rw [h.retiringDead x hrOld] at hexWs; cases hexWs
        simp [beq_false_of_ne hxne, h.retiringDead x hrOld]
      · have hEq : x = ws := beq_iff_eq.mp hxws
        subst hEq; simp
    · -- retiringHasOrig
      intro x hr
      dsimp only at hr ⊢
      exact hasLiveOrigin_iff.mp (Bool.and_eq_true_iff.mp hr).2
    · -- retiredDead
      intro x hr
      dsimp only at hr ⊢
      rcases Bool.or_eq_true_iff.mp hr with hrOld | hrNew
      · have hxne : x ≠ ws := by
          intro heq; subst heq; rw [h.retiredDead x hrOld] at hexWs; cases hexWs
        simp [beq_false_of_ne hxne, h.retiredDead x hrOld]
      · rcases Bool.or_eq_true_iff.mp (Bool.and_eq_true_iff.mp hrNew).1 with hret | hxws
        · have hxne : x ≠ ws := by
            intro heq; subst heq; rw [h.retiringDead x hret] at hexWs; cases hexWs
          simp [beq_false_of_ne hxne, h.retiringDead x hret]
        · have hEq : x = ws := beq_iff_eq.mp hxws
          subst hEq; simp
    · -- retiredNotRetir
      intro x hr
      dsimp only at hr ⊢
      rcases Bool.or_eq_true_iff.mp hr with hrOld | hrNew
      · have hxne : x ≠ ws := by
          intro heq; subst heq; rw [h.retiredDead x hrOld] at hexWs; cases hexWs
        simp [h.retiredNotRetir x hrOld, beq_false_of_ne hxne]
      · have hnot : (!hasLiveOrigin live' orig' x) = true := (Bool.and_eq_true_iff.mp hrNew).2
        have hno : hasLiveOrigin live' orig' x = false := by
          cases hv : hasLiveOrigin live' orig' x
          · rfl
          · rw [hv] at hnot; cases hnot
        have : (wasRetir x && hasLiveOrigin live' orig' x) = false := by simp [hno]
        exact this
    · -- retiredSafe
      intro x hr q
      dsimp only at hr ⊢
      rcases Bool.or_eq_true_iff.mp hr with hrOld | hrNew
      · by_cases hk : (st.ptyOwner q == some ws) = true
        · simp [hk]
        · have hkf : (st.ptyOwner q == some ws) = false := Bool.eq_false_iff.mpr hk
          simp only [hkf, Bool.false_eq_true, ↓reduceIte]
          exact h.retiredSafe x hrOld q
      · have hnot : (!hasLiveOrigin live' orig' x) = true := (Bool.and_eq_true_iff.mp hrNew).2
        have hno : ∀ r ∈ live', orig' r ≠ some x :=
          hasLiveOrigin_false_iff.mp (by cases hv : hasLiveOrigin live' orig' x; rfl; rw [hv] at hnot; cases hnot)
        by_cases hk : (st.ptyOwner q == some ws) = true
        · simp [hk]
        · have hkf : (st.ptyOwner q == some ws) = false := Bool.eq_false_iff.mpr hk
          intro heq
          simp only [hkf, Bool.false_eq_true, ↓reduceIte] at heq
          have hqSome : (st.origin q).isSome = true := by simp [heq]
          have hqLive : q ∈ live' := by
            simp only [live', killed, List.mem_filter, Bool.not_eq_true']
            exact ⟨(h.liveSpec q).mpr ((h.originLive q).mp hqSome), hkf⟩
          exact hno q hqLive (by
            simp only [orig', killed, hkf, Bool.false_eq_true, ↓reduceIte]
            exact heq)
  · simp only [hexWs, Bool.not_false, ↓reduceIte]; exact h

/-- **Theorem 8**: Single-step inductive preservation of `Registry.WF`. -/
theorem step_preserves_wf (st : Registry) (h : st.WF) (act : RegAction) :
    (step st act).WF := by
  cases act with
  | attachWindow w ws => exact attachWindow_preserves_wf st h w ws
  | detachWindow w    => exact detachWindow_preserves_wf st h w
  | spawnPty ws p     => exact spawnPty_preserves_wf st h ws p
  | movePty p toWs    => exact movePty_preserves_wf st h p toWs
  | removePty p       => exact removePty_preserves_wf st h p
  | endWorkspace ws   => exact endWorkspace_preserves_wf st h ws

/-- **Theorem 9**: Multi-step trace preservation of `Registry.WF`. -/
theorem stepMany_preserves_wf (st : Registry) (h : st.WF) (acts : List RegAction) :
    (stepMany st acts).WF := by
  induction acts generalizing st with
  | nil => exact h
  | cons a as ih => exact ih (step st a) (step_preserves_wf st h a)

/-! ## Uniqueness, Atomic Transfer & Sandbox Retirement Safety / Termination -/

/-- **Theorem 10 (Window Bijection Uniqueness)**: In any `WF` registry, no two distinct windows
    show the same workspace, and no two distinct workspaces share a window. -/
theorem window_bijection_unique_owner (st : Registry) (h : st.WF) :
    (∀ w1 w2 ws, st.byWindow w1 = some ws → st.byWindow w2 = some ws → w1 = w2) ∧
    (∀ ws1 ws2 w, st.wsExists ws1 = true → st.wsExists ws2 = true →
      st.wsWindow ws1 = some w → st.wsWindow ws2 = some w → ws1 = ws2) := by
  refine ⟨?_, ?_⟩
  · intro w1 w2 ws h1 h2
    have hw1 := (h.winBijFwd w1 ws h1).2
    have hw2 := (h.winBijFwd w2 ws h2).2
    rw [hw1] at hw2
    injection hw2
  · intro ws1 ws2 w hex1 hex2 h1 h2
    have hb1 := h.winBijBwd ws1 w hex1 h1
    have hb2 := h.winBijBwd ws2 w hex2 h2
    rw [hb1] at hb2
    injection hb2

/-- **Theorem 11 (PTY Ownership Uniqueness)**: In any `WF` registry, every live PTY belongs to at
    most one workspace. -/
theorem pty_bijection_unique_owner (st : Registry) (h : st.WF) (ws1 ws2 : WsId) (p : PtyId)
    (h1 : st.wsExists ws1 = true) (h2 : st.wsExists ws2 = true)
    (hp1 : st.wsPtys ws1 p = true) (hp2 : st.wsPtys ws2 p = true) :
    ws1 = ws2 := by
  have ho1 := h.ptyBijBwd ws1 p h1 hp1
  have ho2 := h.ptyBijBwd ws2 p h2 hp2
  rw [ho1] at ho2
  injection ho2

/-- **Theorem 12 (Atomic Cross-Window Transfer)**: `movePty` atomically moves `p` to `toWs`,
    leaves `p` in NO other workspace, and preserves `origin p` unchanged. -/
theorem movePty_atomic_transfer (st : Registry) (h : st.WF) (p : PtyId) (fromWs toWs : WsId)
    (hown : st.ptyOwner p = some fromWs) (hexTo : st.wsExists toWs = true) :
    let st' := movePty st p toWs
    st'.ptyOwner p = some toWs ∧
    st'.wsPtys toWs p = true ∧
    (∀ ws', ws' ≠ toWs → st'.wsPtys ws' p = false) ∧
    st'.origin p = st.origin p := by
  have hwf := movePty_preserves_wf st h p toWs
  have hown' : (movePty st p toWs).ptyOwner p = some toWs := by
    unfold movePty
    rw [hown]
    by_cases hEq : fromWs = toWs
    · subst hEq; simp [hown]
    · simp [hexTo, beq_false_of_ne hEq]
  have horig' : (movePty st p toWs).origin p = st.origin p := by
    unfold movePty; rw [hown]
    by_cases hskip : !st.wsExists toWs || fromWs == toWs <;> simp [hskip]
  refine ⟨hown', (hwf.ptyBijFwd p toWs hown').2, ?_, horig'⟩
  intro ws' hne
  cases hex' : (movePty st p toWs).wsExists ws'
  · exact hwf.deadWsNoPtys ws' p hex'
  · cases hwp : (movePty st p toWs).wsPtys ws' p
    · rfl
    · exfalso
      have ho := hwf.ptyBijBwd ws' p hex' hwp
      rw [hown'] at ho
      injection ho with hEq
      exact hne hEq.symm

/-- **Theorem 13 (Sandbox Retirement Safety)**: In any `WF` registry, a sandbox is NEVER retired
    while any live PTY still has `origin = some ws`. -/
theorem sandbox_retirement_safety (st : Registry) (h : st.WF) (ws : WsId) (p : PtyId)
    (horig : st.origin p = some ws) :
    st.retired ws = false := by
  cases hr : st.retired ws
  · rfl
  · exact absurd horig (h.retiredSafe ws hr p)

/-- Remove a list of PTYs one by one via `removePty`. -/
def removePtys (st : Registry) (ps : List PtyId) : Registry :=
  ps.foldl removePty st

private theorem removePtys_retires_aux (ps : List PtyId) :
    ∀ (st : Registry) (ws : WsId),
      st.WF →
      st.retiring ws = true →
      (∀ p ∈ emigrants st ws, p ∈ ps) →
      let st' := removePtys st ps
      st'.WF ∧ st'.retiring ws = false ∧ st'.retired ws = true ∧ ∀ p, st'.origin p ≠ some ws := by
  induction ps with
  | nil =>
      intro st ws hwf hret hsub
      -- Cannot have any emigrant if emigrants ⊆ []
      exfalso
      rcases hwf.retiringHasOrig ws hret with ⟨p, hpLive, hpOrig⟩
      have hmem : p ∈ emigrants st ws := by
        unfold emigrants
        exact List.mem_filter.mpr ⟨hpLive, beq_iff_eq.mpr hpOrig⟩
      cases hsub p hmem
  | cons p ps ih =>
      intro st ws hwf hret hsub
      let st1 := removePty st p
      have hwf1 : st1.WF := removePty_preserves_wf st hwf p
      simp only [removePtys, List.foldl_cons]
      by_cases hret1 : st1.retiring ws = true
      · -- Still retiring after removing p; apply IH on ps
        apply ih st1 ws hwf1 hret1
        intro q hq
        unfold emigrants at hq
        rw [List.mem_filter] at hq
        have hqOrig1 : st1.origin q = some ws := beq_iff_eq.mp hq.2
        have hqp : q ≠ p := by
          intro hEq; subst hEq
          unfold st1 removePty at hqOrig1
          cases hown : st.ptyOwner q with
          | none =>
              have hs := (hwf.originLive q).mp (by rw [hown] at hqOrig1; simp [hqOrig1])
              simp [hown] at hs
          | some _ => rw [hown] at hqOrig1; simp at hqOrig1
        have hqInOld : q ∈ emigrants st ws := by
          unfold st1 removePty at hq hqOrig1
          cases hown : st.ptyOwner p with
          | none => rw [hown] at hq; exact List.mem_filter.mpr hq
          | some _ =>
              rw [hown] at hq hqOrig1
              simp only [List.mem_filter, bne_iff_ne, ne_eq, beq_false_of_ne hqp, Bool.false_eq_true, ↓reduceIte] at hq hqOrig1
              exact List.mem_filter.mpr ⟨hq.1.1, beq_iff_eq.mpr hqOrig1⟩
        have hmem := hsub q hqInOld
        simp only [List.mem_cons] at hmem
        rcases hmem with rfl | hps
        · exact absurd rfl hqp
        · exact hps
      · -- Already retired by removing p! Show remaining removals preserve retired = true
        have hret1f : st1.retiring ws = false := Bool.eq_false_iff.mpr hret1
        have hretired1 : st1.retired ws = true := by
          dsimp only [st1, removePty] at hret1f ⊢
          cases hown : st.ptyOwner p with
          | none =>
              rw [hown] at hret1f; dsimp only at hret1f; rw [hret] at hret1f; cases hret1f
          | some _ =>
              rw [hown] at hret1f
              dsimp only at hret1f ⊢
              simp only [hret, Bool.true_and] at hret1f ⊢
              rw [hret1f]
              simp
        have hpres : ∀ (qs : List PtyId) (s : Registry),
            s.WF → s.retired ws = true →
            let s' := removePtys s qs
            s'.WF ∧ s'.retiring ws = false ∧ s'.retired ws = true ∧ ∀ q, s'.origin q ≠ some ws := by
          intro qs
          induction qs with
          | nil =>
              intro s hs hsr
              exact ⟨hs, hs.retiredNotRetir ws hsr, hsr, hs.retiredSafe ws hsr⟩
          | cons r rs ihr =>
              intro s hs hsr
              simp only [removePtys, List.foldl_cons]
              apply ihr (removePty s r) (removePty_preserves_wf s hs r)
              unfold removePty
              cases hown : s.ptyOwner r with
              | none => exact hsr
              | some _ => simp [hsr]
        exact hpres ps st1 hwf1 hretired1

/-- **Theorem 14 (Sandbox Retirement Termination & Zero Leaked Origins)**: For any `WF` registry
    where sandbox `ws` is `retiring`, removing its emigrated PTYs (`emigrants st ws`) via
    `removePty` completes retirement with `retiring ws = false`, `retired ws = true`, and zero
    remaining `origin` entries pointing to `ws`. -/
theorem sandbox_retirement_termination (st : Registry) (h : st.WF) (ws : WsId)
    (hret : st.retiring ws = true) :
    let st' := removePtys st (emigrants st ws)
    st'.WF ∧
    st'.retiring ws = false ∧
    st'.retired ws = true ∧
    (∀ p, st'.origin p ≠ some ws) :=
  removePtys_retires_aux (emigrants st ws) st ws h hret (fun _ hp => hp)

end QuttyFormal.OwnershipBijection
