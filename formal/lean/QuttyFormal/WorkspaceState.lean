/-!
# Formal Verification of Qutty's `WorkspaceState` Reducer

Machine-checked Lean 4 proofs (zero `sorry`, zero custom axioms) of the pure workspace
state-machine invariants in `lib/workspace/store.ts`, `lib/workspace/groups.ts`, and
`lib/workspace/freeform.ts`:

- **Tile & Group Identity**: tile IDs (`tiles.map Tile.id`) and group IDs (`groups.map TileGroup.id`)
  are duplicate-free (`Nodup`).
- **MRU Partition & Permutation**: `mru` is always a permutation (`List.Perm`) of `tiles.map Tile.id`,
  strictly partitioned so every shown tile precedes every minimized tile (`ShownBeforeMinimized`).
- **Creation/Slot Order**: `order` is always a permutation of `tiles.map Tile.id`.
- **Focus Consistency**: `focusedId` always equals the first shown tile in `mru` (or `none` if all
  tiles are minimized or the workspace is empty).
- **Free-form Geometry Consistency**:
  - `freeform.maximized` is duplicate-free and contains only shown tiles (disjoint from minimized).
  - `freeform.z` is duplicate-free, a subset of existing tile IDs, and has `focusedId` on top
    (`getLast? = some fid`) whenever a tile is focused.
- **Collapsed Group Consistency**: every member of a collapsed group is minimized; focusing,
  restoring, or maximizing a member expands its group.
- **Inductive Preservation**: `empty_wf`, `step_preserves_wf`, and `stepMany_preserves_wf` across
  arbitrary sequences of `add`, `close`, `focus`, `minimize`, `restore`, `toggleMaximize`, and
  `collapseGroup` actions, plus behavioral corollaries for each core action.
-/

namespace QuttyFormal.WorkspaceState

/-- A workspace tile (`TerminalEntry` in `lib/workspace/store.ts`). -/
structure Tile where
  id        : Nat
  minimized : Bool
  group     : Option Nat
  deriving DecidableEq, Repr

/-- A tile group (`TileGroup` in `lib/workspace/groups.ts`). -/
structure TileGroup where
  id        : Nat
  collapsed : Bool
  deriving DecidableEq, Repr

/-- Free-form MDI z-order (back-to-front) and maximized tile set (`lib/workspace/freeform.ts`). -/
structure FreeformState where
  z         : List Nat
  maximized : List Nat
  deriving DecidableEq, Repr

/-- Pure workspace reducer state (`WorkspaceState` in `lib/workspace/store.ts`). -/
structure WorkspaceState where
  tiles     : List Tile
  mru       : List Nat
  order     : List Nat
  focusedId : Option Nat
  freeform  : FreeformState
  groups    : List TileGroup
  deriving DecidableEq, Repr

/-- Core workspace actions modeled from `lib/workspace/store.ts` & `groups.ts`. -/
inductive Action where
  | add (id : Nat)
  | close (id : Nat)
  | focus (id : Nat)
  | minimize (id : Nat)
  | restore (id : Nat)
  | toggleMaximize (id : Nat)
  | collapseGroup (gid : Nat)
  deriving DecidableEq, Repr

/-- Initial empty workspace. -/
def WorkspaceState.empty : WorkspaceState :=
  { tiles := [], mru := [], order := [], focusedId := none,
    freeform := { z := [], maximized := [] }, groups := [] }

/-- Tile ID list in creation order. -/
def tileIds (tiles : List Tile) : List Nat :=
  tiles.map Tile.id

/-- Whether tile `id` exists and is minimized. -/
def isMinimized (tiles : List Tile) (id : Nat) : Bool :=
  match tiles.find? (fun t => t.id == id) with
  | some t => t.minimized
  | none   => false

/-- Whether tile `id` exists and is shown (not minimized). -/
def isShown (tiles : List Tile) (id : Nat) : Bool :=
  match tiles.find? (fun t => t.id == id) with
  | some t => !t.minimized
  | none   => false

/-- First shown tile in `mru`, or `none` if none is shown (`shownFocus` in `store.ts`). -/
def firstShown (tiles : List Tile) (mru : List Nat) : Option Nat :=
  mru.find? (fun id => isShown tiles id)

/-- Move `id` to the front of a list, removing any prior occurrence (`touch` in `layout/mod.ts`). -/
def touch (xs : List Nat) (id : Nat) : List Nat :=
  id :: xs.filter (· != id)

/-- Move `id` to the end of a list, removing any prior occurrence (`raise` in `freeform.ts`). -/
def raise (xs : List Nat) (id : Nat) : List Nat :=
  xs.filter (· != id) ++ [id]

/-- Put the focused tile on top of `freeform.z` (`focusedOnTop` in `store.ts`). -/
def raiseFocused (z : List Nat) : Option Nat → List Nat
  | some id => raise z id
  | none    => z

/-- Set maximized flag on `id` in `FreeformState` (`setMaximized` in `freeform.ts`). -/
def setMaximized (ff : FreeformState) (id : Nat) (on : Bool) : FreeformState :=
  if on then
    { ff with maximized := ff.maximized.filter (· != id) ++ [id] }
  else
    { ff with maximized := ff.maximized.filter (· != id) }

/-- Remove `id` from free-form geometry (`dropTile` in `freeform.ts`). -/
def dropTile (ff : FreeformState) (id : Nat) : FreeformState :=
  { z := ff.z.filter (· != id), maximized := ff.maximized.filter (· != id) }

/-- Expand the group containing tile `id`, if that group is collapsed (`expandGroupOf` in `groups.ts`). -/
def expandGroupOf (tiles : List Tile) (groups : List TileGroup) (id : Nat) : List TileGroup :=
  match tiles.find? (fun t => t.id == id) with
  | some t =>
      match t.group with
      | some gid => groups.map (fun g => if g.id == gid then { g with collapsed := false } else g)
      | none     => groups
  | none => groups

/-- Set `minimized` flag on tile `id`. -/
def setTileMinimized (tiles : List Tile) (id : Nat) (on : Bool) : List Tile :=
  tiles.map (fun t => if t.id == id then { t with minimized := on } else t)

/-! ## Partition Invariant: Shown Before Minimized in MRU -/

/-- Every ID in `xs` refers to a minimized tile in `tiles`. -/
inductive AllMinimized (tiles : List Tile) : List Nat → Prop where
  | nil : AllMinimized tiles []
  | cons {x xs} : isMinimized tiles x = true → AllMinimized tiles xs → AllMinimized tiles (x :: xs)

/-- `xs` is partitioned so every shown tile strictly precedes every minimized tile. -/
inductive ShownBeforeMinimized (tiles : List Tile) : List Nat → Prop where
  | nil : ShownBeforeMinimized tiles []
  | consShown {x xs} :
      isMinimized tiles x = false → ShownBeforeMinimized tiles xs → ShownBeforeMinimized tiles (x :: xs)
  | consMin {x xs} :
      isMinimized tiles x = true → AllMinimized tiles xs → ShownBeforeMinimized tiles (x :: xs)

/-! ## `WellFormed` Invariant Bundle -/

/-- Complete structural & behavioral invariant for `WorkspaceState`. -/
structure WorkspaceState.WellFormed (st : WorkspaceState) : Prop where
  idsNodup        : (tileIds st.tiles).Nodup
  mruPerm         : st.mru.Perm (tileIds st.tiles)
  mruPartitioned  : ShownBeforeMinimized st.tiles st.mru
  orderPerm       : st.order.Perm (tileIds st.tiles)
  focusedEq       : st.focusedId = firstShown st.tiles st.mru
  maxNodup        : st.freeform.maximized.Nodup
  maxValid        : ∀ id ∈ st.freeform.maximized, isShown st.tiles id = true
  zNodup          : st.freeform.z.Nodup
  zSubset         : ∀ id ∈ st.freeform.z, id ∈ tileIds st.tiles
  zTop            : ∀ id, st.focusedId = some id → st.freeform.z.getLast? = some id
  groupsNodup     : (st.groups.map TileGroup.id).Nodup
  collapsedAllMin : ∀ g ∈ st.groups, g.collapsed = true →
                      ∀ t ∈ st.tiles, t.group = some g.id → t.minimized = true

/-! ## Core Reducer Actions -/

/-- Add a new tile `id` (no-op if `id` already exists). -/
def addTile (st : WorkspaceState) (id : Nat) : WorkspaceState :=
  if id ∈ tileIds st.tiles then st
  else
    let entry : Tile := { id := id, minimized := false, group := none }
    let tiles' := st.tiles ++ [entry]
    let mru' := id :: st.mru
    let order' := st.order ++ [id]
    let z' := raise st.freeform.z id
    { st with
      tiles := tiles',
      mru := mru',
      order := order',
      focusedId := some id,
      freeform := { st.freeform with z := z' } }

/-- Close tile `id` and remove it from every collection (`remove` in `store.ts`). -/
def closeTile (st : WorkspaceState) (id : Nat) : WorkspaceState :=
  if id ∈ tileIds st.tiles then
    let tiles' := st.tiles.filter (fun t => t.id != id)
    let mru' := st.mru.filter (· != id)
    let order' := st.order.filter (· != id)
    let focused' := firstShown tiles' mru'
    let ff0 := dropTile st.freeform id
    let ff' := { ff0 with z := raiseFocused ff0.z focused' }
    { st with
      tiles := tiles',
      mru := mru',
      order := order',
      focusedId := focused',
      freeform := ff' }
  else st

/-- Focus tile `id` (restoring it and expanding its group if minimized; `focus` in `store.ts`). -/
def focusTile (st : WorkspaceState) (id : Nat) : WorkspaceState :=
  if id ∈ tileIds st.tiles then
    let groups' := expandGroupOf st.tiles st.groups id
    let tiles' := setTileMinimized st.tiles id false
    let mru' := touch st.mru id
    let z' := raise st.freeform.z id
    { st with
      tiles := tiles',
      mru := mru',
      focusedId := some id,
      freeform := { st.freeform with z := z' },
      groups := groups' }
  else st

/-- Minimize tile `id`: move to MRU end, clear maximized, hand focus to next shown tile. -/
def minimizeTile (st : WorkspaceState) (id : Nat) : WorkspaceState :=
  if id ∈ tileIds st.tiles then
    let tiles' := setTileMinimized st.tiles id true
    let mru' := st.mru.filter (· != id) ++ [id]
    let focused' := firstShown tiles' mru'
    let ff0 := setMaximized st.freeform id false
    let ff' := { ff0 with z := raiseFocused ff0.z focused' }
    { st with
      tiles := tiles',
      mru := mru',
      focusedId := focused',
      freeform := ff' }
  else st

/-- Restore tile `id`: show it, expand its group, clear maximized, promote to MRU front & focus. -/
def restoreTile (st : WorkspaceState) (id : Nat) : WorkspaceState :=
  if id ∈ tileIds st.tiles then
    let groups' := expandGroupOf st.tiles st.groups id
    let tiles' := setTileMinimized st.tiles id false
    let mru' := touch st.mru id
    let ff0 := setMaximized st.freeform id false
    let ff' := { ff0 with z := raise ff0.z id }
    { st with
      tiles := tiles',
      mru := mru',
      focusedId := some id,
      freeform := ff',
      groups := groups' }
  else st

/-- Toggle free-form maximize on tile `id`. -/
def toggleMaximizeTile (st : WorkspaceState) (id : Nat) : WorkspaceState :=
  if id ∈ tileIds st.tiles then
    if id ∈ st.freeform.maximized then
      let ff' := setMaximized st.freeform id false
      { st with freeform := ff' }
    else
      let groups' := expandGroupOf st.tiles st.groups id
      let tiles' := setTileMinimized st.tiles id false
      let mru' := touch st.mru id
      let ff0 := setMaximized st.freeform id true
      let ff' := { ff0 with z := raise ff0.z id }
      { st with
        tiles := tiles',
        mru := mru',
        focusedId := some id,
        freeform := ff',
        groups := groups' }
  else st

/-- Collapse group `gid`: minimize all members, push them to the back of MRU, clear maximized. -/
def collapseGroup (st : WorkspaceState) (gid : Nat) : WorkspaceState :=
  let isMember (t : Tile) : Bool := t.group == some gid
  let memberIds := (st.tiles.filter isMember).map Tile.id
  let tiles' := st.tiles.map (fun t => if isMember t then { t with minimized := true } else t)
  let mru' := st.mru.filter (fun x => !(x ∈ memberIds)) ++ st.mru.filter (fun x => x ∈ memberIds)
  let focused' := firstShown tiles' mru'
  let max' := st.freeform.maximized.filter (fun x => !(x ∈ memberIds))
  let z' := raiseFocused st.freeform.z focused'
  let groups' := st.groups.map (fun g => if g.id == gid then { g with collapsed := true } else g)
  { st with
    tiles := tiles',
    mru := mru',
    focusedId := focused',
    freeform := { z := z', maximized := max' },
    groups := groups' }

/-- Single-step workspace reducer. -/
def step (st : WorkspaceState) : Action → WorkspaceState
  | .add id            => addTile st id
  | .close id          => closeTile st id
  | .focus id          => focusTile st id
  | .minimize id       => minimizeTile st id
  | .restore id        => restoreTile st id
  | .toggleMaximize id => toggleMaximizeTile st id
  | .collapseGroup gid => collapseGroup st gid

/-- Execute an arbitrary sequence of workspace actions. -/
def stepMany (st : WorkspaceState) (acts : List Action) : WorkspaceState :=
  acts.foldl step st

/-! ## Helper Lemmas -/

private theorem find?_eq_some_of_mem_nodup {tiles : List Tile} {t : Tile}
    (hnodup : (tileIds tiles).Nodup) (hmem : t ∈ tiles) :
    tiles.find? (fun x => x.id == t.id) = some t := by
  induction tiles with
  | nil => cases hmem
  | cons hd tl ih =>
      simp only [tileIds, List.map_cons, List.nodup_cons] at hnodup
      simp only [List.mem_cons] at hmem
      simp only [List.find?]
      rcases hmem with rfl | htl
      · simp
      · have hne : (hd.id == t.id) = false := by
          cases h : (hd.id == t.id)
          · rfl
          · exfalso
            have heq : hd.id = t.id := beq_iff_eq.mp h
            exact hnodup.1 (heq ▸ List.mem_map.mpr ⟨t, htl, rfl⟩)
        simp only [hne]
        exact ih hnodup.2 htl

private theorem find?_eq_none_of_not_mem {tiles : List Tile} {id : Nat}
    (hnot : id ∉ tileIds tiles) :
    tiles.find? (fun x => x.id == id) = none := by
  induction tiles with
  | nil => rfl
  | cons hd tl ih =>
      simp only [tileIds, List.map_cons, List.mem_cons, not_or] at hnot
      simp only [List.find?]
      have hne : (hd.id == id) = false := by
        cases h : (hd.id == id)
        · rfl
        · exfalso; exact hnot.1 (beq_iff_eq.mp h).symm
      simp only [hne]
      exact ih hnot.2

private theorem mem_tileIds_of_isShown {tiles : List Tile} {id : Nat}
    (h : isShown tiles id = true) : id ∈ tileIds tiles := by
  unfold isShown at h
  cases hf : tiles.find? (fun t => t.id == id) with
  | none => rw [hf] at h; cases h
  | some t =>
      have hmem := List.mem_of_find?_eq_some hf
      have heq := List.find?_some hf
      simp only [beq_iff_eq] at heq
      exact List.mem_map.mpr ⟨t, hmem, heq⟩

private theorem isMinimized_eq_false_of_isShown {tiles : List Tile} {id : Nat}
    (h : isShown tiles id = true) : isMinimized tiles id = false := by
  dsimp only [isShown] at h
  dsimp only [isMinimized]
  cases hf : tiles.find? (fun t => t.id == id) with
  | none => simp [hf] at h
  | some t =>
      simp only [hf] at h ⊢
      cases hm : t.minimized
      · rfl
      · simp [hm] at h

private theorem isShown_of_mem_not_min {tiles : List Tile} {id : Nat}
    (hmem : id ∈ tileIds tiles) (hmin : isMinimized tiles id = false) :
    isShown tiles id = true := by
  unfold isMinimized at hmin
  unfold isShown
  cases hf : tiles.find? (fun t => t.id == id) with
  | none =>
      exfalso
      rcases List.mem_map.mp hmem with ⟨t, ht, htid⟩
      have hnone := List.find?_eq_none.mp hf t ht
      simp [htid] at hnone
  | some t =>
      rw [hf] at hmin
      simp [hmin]

private theorem tileIds_setTileMinimized (tiles : List Tile) (id : Nat) (on : Bool) :
    tileIds (setTileMinimized tiles id on) = tileIds tiles := by
  induction tiles with
  | nil => rfl
  | cons hd tl ih =>
      unfold tileIds setTileMinimized at ih ⊢
      simp only [List.map_cons]
      by_cases h : hd.id == id
      · simp only [h, ↓reduceIte]; exact congrArg (hd.id :: ·) ih
      · simp only [h, Bool.false_eq_true, ↓reduceIte]; exact congrArg (hd.id :: ·) ih

private theorem find?_setTileMinimized_self {tiles : List Tile} {id : Nat} {on : Bool}
    (hmem : id ∈ tileIds tiles) :
    ∃ t, (setTileMinimized tiles id on).find? (fun x => x.id == id) = some t ∧
         t.id = id ∧ t.minimized = on := by
  induction tiles with
  | nil => simp [tileIds] at hmem
  | cons hd tl ih =>
      simp only [tileIds, List.map_cons, List.mem_cons] at hmem
      simp only [setTileMinimized, List.map_cons, List.find?]
      by_cases h : hd.id == id
      · have heq : hd.id = id := beq_iff_eq.mp h
        refine ⟨{ hd with minimized := on }, ?_, heq, rfl⟩
        simp [h, heq]
      · simp only [h, Bool.false_eq_true, ↓reduceIte]
        have htl : id ∈ tileIds tl := by
          rcases hmem with rfl | htl
          · simp at h
          · exact htl
        exact ih htl

private theorem find?_setTileMinimized_ne {tiles : List Tile} {id x : Nat} {on : Bool}
    (hne : x ≠ id) :
    (setTileMinimized tiles id on).find? (fun t => t.id == x) =
    tiles.find? (fun t => t.id == x) := by
  induction tiles with
  | nil => rfl
  | cons hd tl ih =>
      unfold setTileMinimized at ih ⊢
      simp only [List.map_cons, List.find?]
      by_cases h : hd.id == id
      · have hne' : (hd.id == x) = false := by
          cases hx : (hd.id == x)
          · rfl
          · exfalso; exact hne ((beq_iff_eq.mp hx).symm.trans (beq_iff_eq.mp h))
        simp only [h, ↓reduceIte, hne']
        exact ih
      · simp only [h, Bool.false_eq_true, ↓reduceIte]
        cases hx : (hd.id == x)
        · exact ih
        · rfl

private theorem isMinimized_setTileMinimized_ne {tiles : List Tile} {id x : Nat} {on : Bool}
    (hne : x ≠ id) :
    isMinimized (setTileMinimized tiles id on) x = isMinimized tiles x := by
  unfold isMinimized
  rw [find?_setTileMinimized_ne hne]

private theorem isShown_setTileMinimized_ne {tiles : List Tile} {id x : Nat} {on : Bool}
    (hne : x ≠ id) :
    isShown (setTileMinimized tiles id on) x = isShown tiles x := by
  unfold isShown
  rw [find?_setTileMinimized_ne hne]

private theorem isMinimized_setTileMinimized_self {tiles : List Tile} {id : Nat} {on : Bool}
    (hmem : id ∈ tileIds tiles) :
    isMinimized (setTileMinimized tiles id on) id = on := by
  rcases find?_setTileMinimized_self (on := on) hmem with ⟨t, hf, _, hmin⟩
  unfold isMinimized
  rw [hf]
  exact hmin

private theorem isShown_setTileMinimized_self {tiles : List Tile} {id : Nat} {on : Bool}
    (hmem : id ∈ tileIds tiles) :
    isShown (setTileMinimized tiles id on) id = !on := by
  rcases find?_setTileMinimized_self (on := on) hmem with ⟨t, hf, _, hmin⟩
  unfold isShown
  rw [hf]
  simp [hmin]

private theorem nodup_filter_ne (xs : List Nat) (id : Nat) (h : xs.Nodup) :
    (xs.filter (· != id)).Nodup :=
  h.filter _

private theorem nodup_append_singleton {α : Type} {xs : List α} {a : α}
    (h : xs.Nodup) (hnot : a ∉ xs) :
    (xs ++ [a]).Nodup := by
  induction xs with
  | nil => simp
  | cons hd tl ih =>
      simp only [List.nodup_cons] at h
      simp only [List.mem_cons, not_or] at hnot
      simp only [List.cons_append, List.nodup_cons]
      refine ⟨?_, ih h.2 hnot.2⟩
      simp only [List.mem_append, List.mem_singleton, not_or]
      exact ⟨h.1, fun heq => hnot.1 heq.symm⟩

private theorem nodup_raise (xs : List Nat) (id : Nat) (h : xs.Nodup) :
    (raise xs id).Nodup := by
  unfold raise
  apply nodup_append_singleton (nodup_filter_ne xs id h)
  simp

private theorem getLast?_raise (xs : List Nat) (id : Nat) :
    (raise xs id).getLast? = some id := by
  unfold raise
  simp

private theorem mem_raise_iff {xs : List Nat} {id x : Nat} :
    x ∈ raise xs id ↔ x = id ∨ x ∈ xs := by
  unfold raise
  simp only [List.mem_append, List.mem_filter, bne_iff_ne, ne_eq, List.mem_singleton]
  by_cases h : x = id
  · subst h; simp
  · simp [h]

private theorem nodup_setMaximized (ff : FreeformState) (id : Nat) (on : Bool)
    (h : ff.maximized.Nodup) :
    (setMaximized ff id on).maximized.Nodup := by
  unfold setMaximized
  cases on
  · exact h.filter _
  · exact nodup_raise ff.maximized id h

private theorem perm_touch {xs : List Nat} {id : Nat} (hnodup : xs.Nodup) (hmem : id ∈ xs) :
    (touch xs id).Perm xs := by
  induction xs with
  | nil => cases hmem
  | cons hd tl ih =>
      simp only [List.nodup_cons] at hnodup
      simp only [List.mem_cons] at hmem
      unfold touch
      simp only [List.filter_cons]
      by_cases heq : hd = id
      · subst heq
        simp only [bne_self_eq_false, Bool.false_eq_true, ↓reduceIte]
        have hfilt : tl.filter (· != hd) = tl := by
          apply List.filter_eq_self.mpr
          intro x hx
          simp only [bne_iff_ne, ne_eq]
          intro hxhd; subst hxhd; exact hnodup.1 hx
        rw [hfilt]
      · have hne : (hd != id) = true := bne_iff_ne.mpr heq
        simp only [hne, ↓reduceIte]
        have htl : id ∈ tl := by
          rcases hmem with rfl | htl
          · exact absurd rfl heq
          · exact htl
        have hperm := ih hnodup.2 htl
        unfold touch at hperm
        exact (List.Perm.swap hd id _).trans (hperm.cons hd)

private theorem perm_raise {xs : List Nat} {id : Nat} (hnodup : xs.Nodup) (hmem : id ∈ xs) :
    (raise xs id).Perm xs := by
  have h1 : (raise xs id).Perm (touch xs id) := by
    unfold raise touch
    exact List.perm_append_comm
  exact h1.trans (perm_touch hnodup hmem)

private theorem allMinimized_filter {tiles : List Tile} {xs : List Nat} {p : Nat → Bool}
    (h : AllMinimized tiles xs) : AllMinimized tiles (xs.filter p) := by
  induction h with
  | nil => exact .nil
  | cons hmin _ ih =>
      simp only [List.filter_cons]
      cases p _
      · exact ih
      · exact .cons hmin ih

private theorem shownBeforeMinimized_filter {tiles : List Tile} {xs : List Nat} {p : Nat → Bool}
    (h : ShownBeforeMinimized tiles xs) : ShownBeforeMinimized tiles (xs.filter p) := by
  induction h with
  | nil => exact .nil
  | consShown hsh _ ih =>
      simp only [List.filter_cons]
      cases p _
      · exact ih
      · exact .consShown hsh ih
  | consMin hmin hall =>
      simp only [List.filter_cons]
      cases p _
      · exact (allMinimized_filter hall).rec .nil (fun hm _ _ => .consMin hm (by assumption))
      · exact .consMin hmin (allMinimized_filter hall)

private theorem allMinimized_to_shownBeforeMinimized {tiles : List Tile} {xs : List Nat}
    (h : AllMinimized tiles xs) : ShownBeforeMinimized tiles xs := by
  cases h with
  | nil => exact .nil
  | cons hm hall => exact .consMin hm hall

private theorem allMinimized_append_singleton {tiles : List Tile} {xs : List Nat} {id : Nat}
    (h : AllMinimized tiles xs) (hid : isMinimized tiles id = true) :
    AllMinimized tiles (xs ++ [id]) := by
  induction h with
  | nil => exact .cons hid .nil
  | cons hm _ ih => exact .cons hm ih

private theorem shownBeforeMinimized_append_singleton {tiles : List Tile} {xs : List Nat} {id : Nat}
    (h : ShownBeforeMinimized tiles xs) (hid : isMinimized tiles id = true) :
    ShownBeforeMinimized tiles (xs ++ [id]) := by
  induction h with
  | nil => exact .consMin hid .nil
  | consShown hsh _ ih => exact .consShown hsh ih
  | consMin hm hall => exact .consMin hm (allMinimized_append_singleton hall hid)

private theorem allMinimized_congr {t1 t2 : List Tile} {xs : List Nat}
    (h : AllMinimized t1 xs)
    (heq : ∀ x ∈ xs, isMinimized t2 x = isMinimized t1 x) :
    AllMinimized t2 xs := by
  induction h with
  | nil => exact .nil
  | cons hm _ ih =>
      refine .cons ?_ (ih (fun x hx => heq x (List.mem_cons_of_mem _ hx)))
      rw [heq _ (List.mem_cons_self ..)]
      exact hm

private theorem shownBeforeMinimized_congr {t1 t2 : List Tile} {xs : List Nat}
    (h : ShownBeforeMinimized t1 xs)
    (heq : ∀ x ∈ xs, isMinimized t2 x = isMinimized t1 x) :
    ShownBeforeMinimized t2 xs := by
  induction h with
  | nil => exact .nil
  | consShown hsh _ ih =>
      refine .consShown ?_ (ih (fun x hx => heq x (List.mem_cons_of_mem _ hx)))
      rw [heq _ (List.mem_cons_self ..)]
      exact hsh
  | consMin hm hall =>
      refine .consMin ?_ (allMinimized_congr hall (fun x hx => heq x (List.mem_cons_of_mem _ hx)))
      rw [heq _ (List.mem_cons_self ..)]
      exact hm

private theorem allMinimized_append {tiles : List Tile} {xs ys : List Nat}
    (hx : AllMinimized tiles xs) (hy : AllMinimized tiles ys) :
    AllMinimized tiles (xs ++ ys) := by
  induction hx with
  | nil => exact hy
  | cons hm _ ih => exact .cons hm ih

private theorem shownBeforeMinimized_append_allMin {tiles : List Tile} {xs ys : List Nat}
    (hx : ShownBeforeMinimized tiles xs) (hy : AllMinimized tiles ys) :
    ShownBeforeMinimized tiles (xs ++ ys) := by
  induction hx with
  | nil => exact allMinimized_to_shownBeforeMinimized hy
  | consShown hsh _ ih => exact .consShown hsh ih
  | consMin hm hall => exact .consMin hm (allMinimized_append hall hy)

private theorem firstShown_mem {tiles : List Tile} {mru : List Nat} {id : Nat}
    (h : firstShown tiles mru = some id) :
    id ∈ mru ∧ isShown tiles id = true := by
  unfold firstShown at h
  exact ⟨List.mem_of_find?_eq_some h, List.find?_some h⟩

private theorem perm_filter_append_filter_not (xs : List Nat) (p : Nat → Bool) :
    (xs.filter (fun x => !p x) ++ xs.filter p).Perm xs := by
  induction xs with
  | nil => simp
  | cons hd tl ih =>
      simp only [List.filter_cons]
      cases hp : p hd
      · simp only [Bool.not_false, ↓reduceIte, Bool.false_eq_true, List.cons_append]
        exact ih.cons hd
      · simp only [Bool.not_true, Bool.false_eq_true, ↓reduceIte]
        exact List.perm_middle.trans (ih.cons hd)

private theorem find?_append_new {tiles : List Tile} {e : Tile} {x : Nat}
    (hnot : e.id ∉ tileIds tiles) :
    (tiles ++ [e]).find? (fun t => t.id == x) =
      if x == e.id then some e else tiles.find? (fun t => t.id == x) := by
  induction tiles with
  | nil =>
      simp only [List.nil_append, List.find?]
      by_cases h : x == e.id
      · have heq : x = e.id := beq_iff_eq.mp h
        simp [h, heq]
      · have hne : (e.id == x) = false := by
          cases h2 : (e.id == x)
          · rfl
          · exfalso; exact h (beq_iff_eq.mpr (beq_iff_eq.mp h2).symm)
        simp [h, hne]
  | cons hd tl ih =>
      simp only [tileIds, List.map_cons, List.mem_cons, not_or] at hnot
      simp only [List.cons_append, List.find?]
      by_cases hhd : hd.id == x
      · have hne : (x == e.id) = false := by
          cases h2 : (x == e.id)
          · rfl
          · exfalso
            have h1 : hd.id = x := beq_iff_eq.mp hhd
            have h2' : x = e.id := beq_iff_eq.mp h2
            exact hnot.1 (h1.trans h2').symm
        simp [hhd, hne]
      · simp only [hhd]
        exact ih hnot.2

private theorem find?_filter_ne {tiles : List Tile} {id x : Nat} (hne : x ≠ id) :
    (tiles.filter (fun t => t.id != id)).find? (fun t => t.id == x) =
    tiles.find? (fun t => t.id == x) := by
  induction tiles with
  | nil => rfl
  | cons hd tl ih =>
      simp only [List.filter_cons]
      by_cases hhd : hd.id != id
      · simp only [hhd, ↓reduceIte, List.find?]
        cases hd.id == x
        · exact ih
        · rfl
      · simp only [hhd, Bool.false_eq_true, ↓reduceIte, List.find?]
        have heq : hd.id = id := by
          simp only [bne_iff_ne, ne_eq, Decidable.not_not] at hhd
          exact hhd
        have hfx : (hd.id == x) = false := by
          rw [heq]; exact beq_false_of_ne hne.symm
        simp only [hfx]
        exact ih

private theorem tileIds_filter_ne (tiles : List Tile) (id : Nat) :
    tileIds (tiles.filter (fun t => t.id != id)) = (tileIds tiles).filter (· != id) := by
  induction tiles with
  | nil => rfl
  | cons hd tl ih =>
      unfold tileIds at ih ⊢
      simp only [List.filter_cons, List.map_cons]
      by_cases h : hd.id != id
      · simp only [h, ↓reduceIte, List.map_cons, ih]
      · simp only [h, Bool.false_eq_true, ↓reduceIte, ih]

private theorem expandGroupOf_map_ids (tiles : List Tile) (groups : List TileGroup) (id : Nat) :
    (expandGroupOf tiles groups id).map TileGroup.id = groups.map TileGroup.id := by
  dsimp only [expandGroupOf]
  cases tiles.find? (fun t => t.id == id) with
  | none => rfl
  | some t =>
      dsimp only
      cases t.group with
      | none => rfl
      | some gid =>
          dsimp only
          induction groups with
          | nil => rfl
          | cons g gs ih =>
              simp only [List.map_cons]
              by_cases h : g.id == gid
              · simp only [h, ↓reduceIte, ih]
              · simp only [h, Bool.false_eq_true, ↓reduceIte, ih]

/-! ## Headline Theorems -/

/-- **Theorem 1**: The empty workspace is well-formed. -/
theorem empty_wf : WorkspaceState.empty.WellFormed := by
  refine ⟨List.nodup_nil, List.Perm.refl _, .nil, List.Perm.refl _, rfl,
          List.nodup_nil, ?_, List.nodup_nil, ?_, ?_, List.nodup_nil, ?_⟩
  · intro _ h; cases h
  · intro _ h; cases h
  · intro _ h; cases h
  · intro _ h; cases h

/-- **Theorem 2**: `addTile` preserves `WellFormed`. -/
theorem addTile_preserves_wf (st : WorkspaceState) (h : st.WellFormed) (id : Nat) :
    (addTile st id).WellFormed := by
  unfold addTile
  by_cases hmem : id ∈ tileIds st.tiles
  · simp only [hmem, ↓reduceIte]; exact h
  · simp only [hmem, ↓reduceIte]
    let entry : Tile := { id := id, minimized := false, group := none }
    let tiles' := st.tiles ++ [entry]
    have htids : tileIds tiles' = tileIds st.tiles ++ [id] := by
      simp [tiles', entry, tileIds]
    have hnodup' : (tileIds tiles').Nodup := by
      rw [htids]
      exact nodup_append_singleton h.idsNodup hmem
    have hmruPerm' : (id :: st.mru).Perm (tileIds tiles') := by
      rw [htids]
      have h1 : (id :: st.mru).Perm (id :: tileIds st.tiles) := h.mruPerm.cons id
      have h2 : (id :: tileIds st.tiles).Perm (tileIds st.tiles ++ [id]) :=
        List.perm_append_comm (l₁ := [id]) (l₂ := tileIds st.tiles)
      exact h1.trans h2
    have hisMinNew : isMinimized tiles' id = false := by
      unfold isMinimized
      rw [find?_append_new hmem]
      simp [entry]
    have hisMinOld : ∀ x ∈ st.mru, isMinimized tiles' x = isMinimized st.tiles x := by
      intro x hx
      have hxIn : x ∈ tileIds st.tiles := h.mruPerm.mem_iff.mp hx
      have hne : (x == id) = false := by
        cases hc : (x == id)
        · rfl
        · exfalso; exact hmem (beq_iff_eq.mp hc ▸ hxIn)
      unfold isMinimized
      rw [find?_append_new hmem]
      simp [entry, hne]
    have hmruPart' : ShownBeforeMinimized tiles' (id :: st.mru) :=
      .consShown hisMinNew (shownBeforeMinimized_congr h.mruPartitioned hisMinOld)
    have horderPerm' : (st.order ++ [id]).Perm (tileIds tiles') := by
      rw [htids]
      exact h.orderPerm.append_right [id]
    have hfocus' : some id = firstShown tiles' (id :: st.mru) := by
      unfold firstShown
      simp only [List.find?]
      have hsh : isShown tiles' id = true := by
        unfold isShown
        rw [find?_append_new hmem]
        simp [entry]
      simp [hsh]
    refine ⟨hnodup', hmruPerm', hmruPart', horderPerm', hfocus',
            h.maxNodup, ?_, nodup_raise st.freeform.z id h.zNodup, ?_, ?_,
            h.groupsNodup, ?_⟩
    · intro x hx
      have hsh := h.maxValid x hx
      have hxIn := mem_tileIds_of_isShown hsh
      have hne : (x == id) = false := by
        cases hc : (x == id)
        · rfl
        · exfalso; exact hmem (beq_iff_eq.mp hc ▸ hxIn)
      unfold isShown
      rw [find?_append_new hmem]
      simp [entry, hne]
      exact hsh
    · intro x hx
      rw [mem_raise_iff] at hx
      rw [htids, List.mem_append, List.mem_singleton]
      rcases hx with rfl | hxOld
      · exact Or.inr rfl
      · exact Or.inl (h.zSubset x hxOld)
    · intro fid hfid
      dsimp only at hfid
      injection hfid with heq; subst heq
      exact getLast?_raise st.freeform.z id
    · intro g hg hcol t ht htg
      simp only [tiles', List.mem_append, List.mem_singleton] at ht
      rcases ht with htOld | rfl
      · exact h.collapsedAllMin g hg hcol t htOld htg
      · simp [entry] at htg

/-- **Theorem 3**: `closeTile` preserves `WellFormed`. -/
theorem closeTile_preserves_wf (st : WorkspaceState) (h : st.WellFormed) (id : Nat) :
    (closeTile st id).WellFormed := by
  unfold closeTile
  by_cases hmem : id ∈ tileIds st.tiles
  · simp only [hmem, ↓reduceIte]
    let tiles' := st.tiles.filter (fun t => t.id != id)
    let mru' := st.mru.filter (· != id)
    let order' := st.order.filter (· != id)
    let focused' := firstShown tiles' mru'
    have htids : tileIds tiles' = (tileIds st.tiles).filter (· != id) :=
      tileIds_filter_ne st.tiles id
    have hnodup' : (tileIds tiles').Nodup := by
      rw [htids]; exact h.idsNodup.filter _
    have hmruPerm' : mru'.Perm (tileIds tiles') := by
      rw [htids]; exact h.mruPerm.filter _
    have horderPerm' : order'.Perm (tileIds tiles') := by
      rw [htids]; exact h.orderPerm.filter _
    have hmruPart' : ShownBeforeMinimized tiles' mru' := by
      have h0 := shownBeforeMinimized_filter (p := (· != id)) h.mruPartitioned
      refine shownBeforeMinimized_congr h0 ?_
      intro x hx
      have hne : x ≠ id := by
        simp only [mru', List.mem_filter, bne_iff_ne, ne_eq] at hx
        exact hx.2
      unfold isMinimized
      rw [find?_filter_ne hne]
    have hz0Nodup : (st.freeform.z.filter (· != id)).Nodup := h.zNodup.filter _
    have hzNodup' : (raiseFocused (st.freeform.z.filter (· != id)) focused').Nodup := by
      cases focused' with
      | none => exact hz0Nodup
      | some fid => exact nodup_raise _ fid hz0Nodup
    refine ⟨hnodup', hmruPerm', hmruPart', horderPerm', rfl,
            h.maxNodup.filter _, ?_, hzNodup', ?_, ?_, h.groupsNodup, ?_⟩
    · intro x hx
      simp only [dropTile, List.mem_filter, bne_iff_ne, ne_eq] at hx
      unfold isShown
      rw [find?_filter_ne hx.2]
      exact h.maxValid x hx.1
    · intro x hx
      dsimp only at hx ⊢
      cases hfc : focused' with
      | none =>
          dsimp only [focused'] at hfc
          rw [hfc] at hx
          simp only [raiseFocused, dropTile, List.mem_filter, bne_iff_ne, ne_eq] at hx
          rw [htids, List.mem_filter]
          exact ⟨h.zSubset x hx.1, bne_iff_ne.mpr hx.2⟩
      | some fid =>
          dsimp only [focused'] at hfc
          rw [hfc] at hx
          simp only [raiseFocused] at hx
          rw [mem_raise_iff] at hx
          rcases hx with rfl | hxOld
          · exact mem_tileIds_of_isShown (firstShown_mem hfc).2
          · simp only [dropTile, List.mem_filter, bne_iff_ne, ne_eq] at hxOld
            rw [htids, List.mem_filter]
            exact ⟨h.zSubset x hxOld.1, bne_iff_ne.mpr hxOld.2⟩
    · intro fid hfid
      dsimp only at hfid ⊢
      rw [hfid]
      exact getLast?_raise _ fid
    · intro g hg hcol t ht htg
      simp only [tiles', List.mem_filter] at ht
      exact h.collapsedAllMin g hg hcol t ht.1 htg
  · simp only [hmem, ↓reduceIte]; exact h

private theorem collapsedAllMin_after_unmin {st : WorkspaceState} (h : st.WellFormed)
    (id : Nat) :
    ∀ g ∈ expandGroupOf st.tiles st.groups id, g.collapsed = true →
      ∀ t ∈ setTileMinimized st.tiles id false, t.group = some g.id → t.minimized = true := by
  intro g hg hcol t ht htg
  simp only [setTileMinimized, List.mem_map] at ht
  rcases ht with ⟨t0, ht0, rfl⟩
  by_cases heq : t0.id == id
  · -- t0 is tile `id`; show its group was expanded (so g.collapsed cannot be true)
    exfalso
    have hid : t0.id = id := beq_iff_eq.mp heq
    have hfind : st.tiles.find? (fun x => x.id == id) = some t0 := by
      rw [← hid]; exact find?_eq_some_of_mem_nodup h.idsNodup ht0
    simp only [heq, ↓reduceIte] at htg
    dsimp only [expandGroupOf] at hg
    rw [hfind] at hg; dsimp only at hg
    rw [htg] at hg; dsimp only at hg
    simp only [List.mem_map] at hg
    rcases hg with ⟨g0, _, hgEq⟩
    by_cases hgid : g0.id == g.id
    · simp only [hgid, ↓reduceIte] at hgEq
      rw [← hgEq] at hcol
      cases hcol
    · simp only [hgid, Bool.false_eq_true, ↓reduceIte] at hgEq
      subst hgEq
      simp at hgid
  · simp only [heq, Bool.false_eq_true, ↓reduceIte] at htg ⊢
    dsimp only [expandGroupOf] at hg
    cases hfind : st.tiles.find? (fun x => x.id == id) with
    | none =>
        rw [hfind] at hg; dsimp only at hg
        exact h.collapsedAllMin g hg hcol t0 ht0 htg
    | some ti =>
        rw [hfind] at hg; dsimp only at hg
        cases hgrp : ti.group with
        | none =>
            rw [hgrp] at hg; dsimp only at hg
            exact h.collapsedAllMin g hg hcol t0 ht0 htg
        | some gid =>
            rw [hgrp] at hg; dsimp only at hg
            simp only [List.mem_map] at hg
            rcases hg with ⟨g0, hg0, rfl⟩
            by_cases hgg : g0.id == gid
            · simp only [hgg, ↓reduceIte] at hcol; cases hcol
            · simp only [hgg, Bool.false_eq_true, ↓reduceIte] at hcol htg
              exact h.collapsedAllMin g0 hg0 hcol t0 ht0 htg

private theorem unmin_shownBeforeMinimized {st : WorkspaceState} (h : st.WellFormed)
    {id : Nat} (hmem : id ∈ tileIds st.tiles) :
    ShownBeforeMinimized (setTileMinimized st.tiles id false) (touch st.mru id) := by
  have hshSelf : isMinimized (setTileMinimized st.tiles id false) id = false :=
    isMinimized_setTileMinimized_self hmem
  have hfilt := shownBeforeMinimized_filter (p := (· != id)) h.mruPartitioned
  have hrest : ShownBeforeMinimized (setTileMinimized st.tiles id false) (st.mru.filter (· != id)) := by
    refine shownBeforeMinimized_congr hfilt ?_
    intro x hx
    simp only [List.mem_filter, bne_iff_ne, ne_eq] at hx
    exact isMinimized_setTileMinimized_ne hx.2
  exact .consShown hshSelf hrest

/-- **Theorem 4**: `focusTile` preserves `WellFormed`. -/
theorem focusTile_preserves_wf (st : WorkspaceState) (h : st.WellFormed) (id : Nat) :
    (focusTile st id).WellFormed := by
  unfold focusTile
  by_cases hmem : id ∈ tileIds st.tiles
  · simp only [hmem, ↓reduceIte]
    let tiles' := setTileMinimized st.tiles id false
    let mru' := touch st.mru id
    have htids : tileIds tiles' = tileIds st.tiles := tileIds_setTileMinimized st.tiles id false
    have hmruNodup : st.mru.Nodup := h.mruPerm.nodup_iff.mpr h.idsNodup
    have hidInMru : id ∈ st.mru := h.mruPerm.mem_iff.mpr hmem
    have hmruPerm' : mru'.Perm (tileIds tiles') := by
      rw [htids]; exact (perm_touch hmruNodup hidInMru).trans h.mruPerm
    have hfocus' : some id = firstShown tiles' mru' := by
      unfold firstShown mru' touch
      simp only [List.find?]
      have hsh : isShown tiles' id = true := isShown_setTileMinimized_self hmem
      simp [hsh]
    refine ⟨htids ▸ h.idsNodup, hmruPerm', unmin_shownBeforeMinimized h hmem,
            htids ▸ h.orderPerm, hfocus', h.maxNodup, ?_,
            nodup_raise st.freeform.z id h.zNodup, ?_, ?_,
            (expandGroupOf_map_ids st.tiles st.groups id) ▸ h.groupsNodup,
            collapsedAllMin_after_unmin h id⟩
    · intro x hx
      by_cases hxe : x = id
      · subst hxe; exact isShown_setTileMinimized_self hmem
      · rw [isShown_setTileMinimized_ne hxe]; exact h.maxValid x hx
    · intro x hx
      rw [htids]
      rw [mem_raise_iff] at hx
      rcases hx with rfl | hxOld
      · exact hmem
      · exact h.zSubset x hxOld
    · intro fid hfid
      dsimp only at hfid
      injection hfid with heq; subst heq
      exact getLast?_raise st.freeform.z id
  · simp only [hmem, ↓reduceIte]; exact h

/-- **Theorem 5**: `minimizeTile` preserves `WellFormed`. -/
theorem minimizeTile_preserves_wf (st : WorkspaceState) (h : st.WellFormed) (id : Nat) :
    (minimizeTile st id).WellFormed := by
  unfold minimizeTile
  by_cases hmem : id ∈ tileIds st.tiles
  · simp only [hmem, ↓reduceIte]
    let tiles' := setTileMinimized st.tiles id true
    let mru' := st.mru.filter (· != id) ++ [id]
    let focused' := firstShown tiles' mru'
    have htids : tileIds tiles' = tileIds st.tiles := tileIds_setTileMinimized st.tiles id true
    have hmruNodup : st.mru.Nodup := h.mruPerm.nodup_iff.mpr h.idsNodup
    have hidInMru : id ∈ st.mru := h.mruPerm.mem_iff.mpr hmem
    have hmruPerm' : mru'.Perm (tileIds tiles') := by
      rw [htids]
      exact (perm_raise hmruNodup hidInMru).trans h.mruPerm
    have hmruPart' : ShownBeforeMinimized tiles' mru' := by
      have hfilt := shownBeforeMinimized_filter (p := (· != id)) h.mruPartitioned
      have hrest : ShownBeforeMinimized tiles' (st.mru.filter (· != id)) := by
        refine shownBeforeMinimized_congr hfilt ?_
        intro x hx
        simp only [List.mem_filter, bne_iff_ne, ne_eq] at hx
        exact isMinimized_setTileMinimized_ne hx.2
      exact shownBeforeMinimized_append_singleton hrest (isMinimized_setTileMinimized_self hmem)
    have hzNodup' : (raiseFocused st.freeform.z focused').Nodup := by
      cases focused' with
      | none => exact h.zNodup
      | some fid => exact nodup_raise st.freeform.z fid h.zNodup
    refine ⟨htids ▸ h.idsNodup, hmruPerm', hmruPart', htids ▸ h.orderPerm, rfl,
            nodup_setMaximized st.freeform id false h.maxNodup, ?_, hzNodup', ?_, ?_,
            h.groupsNodup, ?_⟩
    · intro x hx
      simp only [setMaximized, Bool.false_eq_true, ↓reduceIte, List.mem_filter, bne_iff_ne, ne_eq] at hx
      rw [isShown_setTileMinimized_ne hx.2]
      exact h.maxValid x hx.1
    · intro x hx
      dsimp only at hx ⊢
      rw [htids]
      cases hfc : focused' with
      | none =>
          dsimp only [focused'] at hfc
          rw [hfc] at hx; exact h.zSubset x hx
      | some fid =>
          dsimp only [focused'] at hfc
          rw [hfc] at hx
          simp only [raiseFocused] at hx
          rw [mem_raise_iff] at hx
          rcases hx with rfl | hxOld
          · have hf := mem_tileIds_of_isShown (firstShown_mem hfc).2
            rw [htids] at hf; exact hf
          · exact h.zSubset x hxOld
    · intro fid hfid
      dsimp only at hfid ⊢
      rw [hfid]; exact getLast?_raise st.freeform.z fid
    · intro g hg hcol t ht htg
      simp only [tiles', setTileMinimized, List.mem_map] at ht
      rcases ht with ⟨t0, ht0, rfl⟩
      by_cases heq : t0.id == id
      · simp [heq]
      · simp only [heq, Bool.false_eq_true, ↓reduceIte] at htg ⊢
        exact h.collapsedAllMin g hg hcol t0 ht0 htg
  · simp only [hmem, ↓reduceIte]; exact h

/-- **Theorem 6**: `restoreTile` preserves `WellFormed`. -/
theorem restoreTile_preserves_wf (st : WorkspaceState) (h : st.WellFormed) (id : Nat) :
    (restoreTile st id).WellFormed := by
  unfold restoreTile
  by_cases hmem : id ∈ tileIds st.tiles
  · simp only [hmem, ↓reduceIte]
    let tiles' := setTileMinimized st.tiles id false
    let mru' := touch st.mru id
    have htids : tileIds tiles' = tileIds st.tiles := tileIds_setTileMinimized st.tiles id false
    have hmruNodup : st.mru.Nodup := h.mruPerm.nodup_iff.mpr h.idsNodup
    have hidInMru : id ∈ st.mru := h.mruPerm.mem_iff.mpr hmem
    have hmruPerm' : mru'.Perm (tileIds tiles') := by
      rw [htids]; exact (perm_touch hmruNodup hidInMru).trans h.mruPerm
    have hfocus' : some id = firstShown tiles' mru' := by
      unfold firstShown mru' touch
      simp only [List.find?]
      have hsh : isShown tiles' id = true := isShown_setTileMinimized_self hmem
      simp [hsh]
    refine ⟨htids ▸ h.idsNodup, hmruPerm', unmin_shownBeforeMinimized h hmem,
            htids ▸ h.orderPerm, hfocus',
            nodup_setMaximized st.freeform id false h.maxNodup, ?_,
            nodup_raise st.freeform.z id h.zNodup, ?_, ?_,
            (expandGroupOf_map_ids st.tiles st.groups id) ▸ h.groupsNodup,
            collapsedAllMin_after_unmin h id⟩
    · intro x hx
      simp only [setMaximized, Bool.false_eq_true, ↓reduceIte, List.mem_filter, bne_iff_ne, ne_eq] at hx
      rw [isShown_setTileMinimized_ne hx.2]
      exact h.maxValid x hx.1
    · intro x hx
      rw [htids]
      rw [mem_raise_iff] at hx
      rcases hx with rfl | hxOld
      · exact hmem
      · exact h.zSubset x hxOld
    · intro fid hfid
      dsimp only at hfid
      injection hfid with heq; subst heq
      exact getLast?_raise st.freeform.z id
  · simp only [hmem, ↓reduceIte]; exact h

/-- **Theorem 7**: `toggleMaximizeTile` preserves `WellFormed`. -/
theorem toggleMaximizeTile_preserves_wf (st : WorkspaceState) (h : st.WellFormed) (id : Nat) :
    (toggleMaximizeTile st id).WellFormed := by
  unfold toggleMaximizeTile
  by_cases hmem : id ∈ tileIds st.tiles
  · simp only [hmem, ↓reduceIte]
    by_cases hmax : id ∈ st.freeform.maximized
    · simp only [hmax, ↓reduceIte]
      refine ⟨h.idsNodup, h.mruPerm, h.mruPartitioned, h.orderPerm, h.focusedEq,
              nodup_setMaximized st.freeform id false h.maxNodup, ?_,
              h.zNodup, h.zSubset, h.zTop, h.groupsNodup, h.collapsedAllMin⟩
      intro x hx
      simp only [setMaximized, Bool.false_eq_true, ↓reduceIte, List.mem_filter] at hx
      exact h.maxValid x hx.1
    · simp only [hmax, ↓reduceIte]
      let tiles' := setTileMinimized st.tiles id false
      let mru' := touch st.mru id
      have htids : tileIds tiles' = tileIds st.tiles := tileIds_setTileMinimized st.tiles id false
      have hmruNodup : st.mru.Nodup := h.mruPerm.nodup_iff.mpr h.idsNodup
      have hidInMru : id ∈ st.mru := h.mruPerm.mem_iff.mpr hmem
      have hmruPerm' : mru'.Perm (tileIds tiles') := by
        rw [htids]; exact (perm_touch hmruNodup hidInMru).trans h.mruPerm
      have hfocus' : some id = firstShown tiles' mru' := by
        unfold firstShown mru' touch
        simp only [List.find?]
        have hsh : isShown tiles' id = true := isShown_setTileMinimized_self hmem
        simp [hsh]
      refine ⟨htids ▸ h.idsNodup, hmruPerm', unmin_shownBeforeMinimized h hmem,
              htids ▸ h.orderPerm, hfocus',
              nodup_setMaximized st.freeform id true h.maxNodup, ?_,
              nodup_raise st.freeform.z id h.zNodup, ?_, ?_,
              (expandGroupOf_map_ids st.tiles st.groups id) ▸ h.groupsNodup,
              collapsedAllMin_after_unmin h id⟩
      · intro x hx
        simp only [setMaximized, ↓reduceIte, List.mem_append, List.mem_filter,
                   bne_iff_ne, ne_eq, List.mem_singleton] at hx
        rcases hx with ⟨hxOld, hne⟩ | rfl
        · rw [isShown_setTileMinimized_ne hne]; exact h.maxValid x hxOld
        · exact isShown_setTileMinimized_self hmem
      · intro x hx
        rw [htids]
        rw [mem_raise_iff] at hx
        rcases hx with rfl | hxOld
        · exact hmem
        · exact h.zSubset x hxOld
      · intro fid hfid
        dsimp only at hfid
        injection hfid with heq; subst heq
        exact getLast?_raise st.freeform.z id
  · simp only [hmem, ↓reduceIte]; exact h

private theorem tileIds_collapse (tiles : List Tile) (gid : Nat) :
    tileIds (tiles.map (fun t => if (t.group == some gid) then { t with minimized := true } else t)) =
    tileIds tiles := by
  induction tiles with
  | nil => rfl
  | cons hd tl ih =>
      unfold tileIds at ih ⊢
      simp only [List.map_cons]
      by_cases h : hd.group == some gid
      · simp only [h, ↓reduceIte, ih]
      · simp only [h, Bool.false_eq_true, ↓reduceIte, ih]

private theorem find?_collapse_eq {tiles : List Tile} {gid x : Nat}
    (hnodup : (tileIds tiles).Nodup) :
    let f := fun t : Tile => if (t.group == some gid) then { t with minimized := true } else t
    (tiles.map f).find? (fun t => t.id == x) = (tiles.find? (fun t => t.id == x)).map f := by
  induction tiles with
  | nil => rfl
  | cons hd tl ih =>
      simp only [tileIds, List.map_cons, List.nodup_cons] at hnodup
      simp only [List.map_cons, List.find?]
      have hidEq : (if (hd.group == some gid) = true then { hd with minimized := true } else hd).id = hd.id := by
        by_cases h : hd.group == some gid <;> simp [h]
      rw [hidEq]
      cases hd.id == x
      · exact ih hnodup.2
      · simp

/-- **Theorem 8**: `collapseGroup` preserves `WellFormed`. -/
theorem collapseGroup_preserves_wf (st : WorkspaceState) (h : st.WellFormed) (gid : Nat) :
    (collapseGroup st gid).WellFormed := by
  unfold collapseGroup
  let isMember : Tile → Bool := fun t => t.group == some gid
  let memberIds := (st.tiles.filter isMember).map Tile.id
  let f : Tile → Tile := fun t => if isMember t then { t with minimized := true } else t
  let tiles' := st.tiles.map f
  let mru1 := st.mru.filter (fun x => !(x ∈ memberIds))
  let mru2 := st.mru.filter (fun x => x ∈ memberIds)
  let mru' := mru1 ++ mru2
  let focused' := firstShown tiles' mru'
  have htids : tileIds tiles' = tileIds st.tiles := tileIds_collapse st.tiles gid
  have hmruPerm' : mru'.Perm (tileIds tiles') := by
    rw [htids]
    exact (perm_filter_append_filter_not st.mru (fun x => decide (x ∈ memberIds))).trans h.mruPerm
  have hmemMin : ∀ x, x ∈ memberIds → isMinimized tiles' x = true := by
    intro x hx
    simp only [memberIds, List.mem_map, List.mem_filter] at hx
    rcases hx with ⟨t, ⟨ht, htm⟩, rfl⟩
    have hf := find?_eq_some_of_mem_nodup h.idsNodup ht
    have htg : t.group = some gid := beq_iff_eq.mp htm
    unfold isMinimized
    rw [find?_collapse_eq h.idsNodup, hf]
    simp [f, isMember, htg]
  have hnonMemEq : ∀ x, x ∉ memberIds → isMinimized tiles' x = isMinimized st.tiles x := by
    intro x hx
    unfold isMinimized
    rw [find?_collapse_eq h.idsNodup]
    cases hf : st.tiles.find? (fun t => t.id == x) with
    | none => rfl
    | some t =>
        have htMem := List.mem_of_find?_eq_some hf
        have htid : t.id = x := by
          have hs := List.find?_some hf; exact beq_iff_eq.mp hs
        have hnotm : t.group ≠ some gid := by
          intro htg
          apply hx
          exact List.mem_map.mpr ⟨t, List.mem_filter.mpr ⟨htMem, by simp [isMember, htg]⟩, htid⟩
        simp [f, isMember, hnotm]
  have hnonMemShown : ∀ x, x ∉ memberIds → isShown tiles' x = isShown st.tiles x := by
    intro x hx
    unfold isShown
    rw [find?_collapse_eq h.idsNodup]
    cases hf : st.tiles.find? (fun t => t.id == x) with
    | none => rfl
    | some t =>
        have htMem := List.mem_of_find?_eq_some hf
        have htid : t.id = x := by
          have hs := List.find?_some hf; exact beq_iff_eq.mp hs
        have hnotm : t.group ≠ some gid := by
          intro htg
          apply hx
          exact List.mem_map.mpr ⟨t, List.mem_filter.mpr ⟨htMem, by simp [isMember, htg]⟩, htid⟩
        simp [f, isMember, hnotm]
  have hpart1 : ShownBeforeMinimized tiles' mru1 := by
    have h0 := shownBeforeMinimized_filter (p := fun x => !(x ∈ memberIds)) h.mruPartitioned
    refine shownBeforeMinimized_congr h0 ?_
    intro x hx
    simp only [mru1, List.mem_filter, Bool.not_eq_true', decide_eq_false_iff_not] at hx
    exact hnonMemEq x hx.2
  have hall2 : AllMinimized tiles' mru2 := by
    have haux : ∀ xs : List Nat, (∀ x ∈ xs, x ∈ memberIds) → AllMinimized tiles' xs := by
      intro xs hxs
      induction xs with
      | nil => exact .nil
      | cons a as ih =>
          exact .cons (hmemMin a (hxs a (List.mem_cons_self ..)))
                      (ih (fun y hy => hxs y (List.mem_cons_of_mem _ hy)))
    apply haux
    intro x hx
    simp only [mru2, List.mem_filter, decide_eq_true_eq] at hx
    exact hx.2
  have hmruPart' : ShownBeforeMinimized tiles' mru' :=
    shownBeforeMinimized_append_allMin hpart1 hall2
  have hzNodup' : (raiseFocused st.freeform.z focused').Nodup := by
    cases focused' with
    | none => exact h.zNodup
    | some fid => exact nodup_raise st.freeform.z fid h.zNodup
  have hgrpsNodup :
      ((st.groups.map (fun g => if g.id == gid then { g with collapsed := true } else g)).map TileGroup.id).Nodup := by
    have hmap : ∀ gs : List TileGroup,
        (gs.map (fun g => if g.id == gid then { g with collapsed := true } else g)).map TileGroup.id =
        gs.map TileGroup.id := by
      intro gs
      induction gs with
      | nil => rfl
      | cons g gs ih =>
          simp only [List.map_cons]
          by_cases hg : g.id == gid
          · simp only [hg, ↓reduceIte, ih]
          · simp only [hg, Bool.false_eq_true, ↓reduceIte, ih]
    rw [hmap st.groups]; exact h.groupsNodup
  refine ⟨htids ▸ h.idsNodup, hmruPerm', hmruPart', htids ▸ h.orderPerm, rfl,
          h.maxNodup.filter _, ?_, hzNodup', ?_, ?_, hgrpsNodup, ?_⟩
  · intro x hx
    dsimp only at hx ⊢
    simp only [List.mem_filter, Bool.not_eq_true', decide_eq_false_iff_not] at hx
    rw [hnonMemShown x hx.2]
    exact h.maxValid x hx.1
  · intro x hx
    dsimp only at hx ⊢
    rw [htids]
    cases hfc : focused' with
    | none =>
        dsimp only [focused'] at hfc
        rw [hfc] at hx; exact h.zSubset x hx
    | some fid =>
        dsimp only [focused'] at hfc
        rw [hfc] at hx
        simp only [raiseFocused] at hx
        rw [mem_raise_iff] at hx
        rcases hx with rfl | hxOld
        · have hf := mem_tileIds_of_isShown (firstShown_mem hfc).2
          rw [htids] at hf; exact hf
        · exact h.zSubset x hxOld
  · intro fid hfid
    dsimp only at hfid ⊢
    rw [hfid]; exact getLast?_raise st.freeform.z fid
  · intro g hg hcol t ht htg
    dsimp only at hg ht ⊢
    simp only [List.mem_map] at hg
    rcases hg with ⟨g0, hg0, rfl⟩
    simp only [List.mem_map] at ht
    rcases ht with ⟨t0, ht0, rfl⟩
    by_cases hgEq : g0.id == gid
    · have hgid : g0.id = gid := beq_iff_eq.mp hgEq
      simp only [hgEq, ↓reduceIte] at htg
      by_cases htMem : (t0.group == some gid) = true
      · simp [htMem]
      · have hfalse : (t0.group == some gid) = false := Bool.eq_false_iff.mpr htMem
        simp only [hfalse, Bool.false_eq_true, ↓reduceIte] at htg
        rw [htg, hgid] at hfalse
        simp at hfalse
    · simp only [hgEq, Bool.false_eq_true, ↓reduceIte] at hcol htg
      by_cases htMem : (t0.group == some gid) = true
      · simp [htMem]
      · have hfalse : (t0.group == some gid) = false := Bool.eq_false_iff.mpr htMem
        simp only [hfalse, Bool.false_eq_true, ↓reduceIte] at htg ⊢
        exact h.collapsedAllMin g0 hg0 hcol t0 ht0 htg

/-- **Theorem 9**: Single-step inductive preservation of `WellFormed` for all actions. -/
theorem step_preserves_wf (st : WorkspaceState) (h : st.WellFormed) (act : Action) :
    (step st act).WellFormed := by
  cases act with
  | add id            => exact addTile_preserves_wf st h id
  | close id          => exact closeTile_preserves_wf st h id
  | focus id          => exact focusTile_preserves_wf st h id
  | minimize id       => exact minimizeTile_preserves_wf st h id
  | restore id        => exact restoreTile_preserves_wf st h id
  | toggleMaximize id => exact toggleMaximizeTile_preserves_wf st h id
  | collapseGroup gid => exact collapseGroup_preserves_wf st h gid

/-- **Theorem 10**: Multi-step trace preservation of `WellFormed` across arbitrary action lists. -/
theorem stepMany_preserves_wf (st : WorkspaceState) (h : st.WellFormed) (acts : List Action) :
    (stepMany st acts).WellFormed := by
  induction acts generalizing st with
  | nil => exact h
  | cons a as ih => exact ih (step st a) (step_preserves_wf st h a)

/-! ## Behavioral Corollaries -/

/-- **Theorem 11**: In any well-formed state, maximized tiles are strictly disjoint from minimized tiles. -/
theorem wf_maximized_disjoint_minimized (st : WorkspaceState) (h : st.WellFormed) (id : Nat)
    (hmax : id ∈ st.freeform.maximized) :
    isMinimized st.tiles id = false :=
  isMinimized_eq_false_of_isShown (h.maxValid id hmax)

/-- **Theorem 12**: `addTile` on a fresh ID preserves uniqueness, puts `id` at MRU front & `z` top,
    and sets `focusedId = some id`. -/
theorem add_unique_and_focuses (st : WorkspaceState) (h : st.WellFormed) (id : Nat)
    (hfresh : id ∉ tileIds st.tiles) :
    let st' := addTile st id
    (tileIds st'.tiles).Nodup ∧
    st'.mru.head? = some id ∧
    st'.focusedId = some id ∧
    st'.freeform.z.getLast? = some id := by
  have hwf := addTile_preserves_wf st h id
  refine ⟨hwf.idsNodup, ?_, ?_, ?_⟩
  · simp [addTile, hfresh]
  · simp [addTile, hfresh]
  · exact hwf.zTop id (by simp [addTile, hfresh])

/-- **Theorem 13**: `focusTile` on an existing tile always promotes it to MRU front, sets
    `focusedId = some id`, clears `minimized`, and raises it to the top of `freeform.z`. -/
theorem focus_promotes_mru_and_focuses (st : WorkspaceState) (h : st.WellFormed) (id : Nat)
    (hmem : id ∈ tileIds st.tiles) :
    let st' := focusTile st id
    st'.mru.head? = some id ∧
    st'.focusedId = some id ∧
    isMinimized st'.tiles id = false ∧
    st'.freeform.z.getLast? = some id := by
  have hwf := focusTile_preserves_wf st h id
  refine ⟨?_, ?_, ?_, ?_⟩
  · simp [focusTile, hmem, touch]
  · simp [focusTile, hmem]
  · simp only [focusTile, hmem, ↓reduceIte]
    exact isMinimized_setTileMinimized_self hmem
  · exact hwf.zTop id (by simp [focusTile, hmem])

/-- **Theorem 14**: `minimizeTile` clears `id` from `freeform.maximized` and hands focus to the
    next shown tile (never keeping focus on the minimized tile `id`). -/
theorem minimize_clears_maximized_and_hands_focus (st : WorkspaceState) (h : st.WellFormed) (id : Nat)
    (hmem : id ∈ tileIds st.tiles) :
    let st' := minimizeTile st id
    id ∉ st'.freeform.maximized ∧
    st'.focusedId ≠ some id ∧
    st'.focusedId = firstShown st'.tiles st'.mru := by
  have hwf := minimizeTile_preserves_wf st h id
  refine ⟨?_, ?_, hwf.focusedEq⟩
  · simp [minimizeTile, hmem, setMaximized]
  · intro hEq
    have hsh := (firstShown_mem (hwf.focusedEq ▸ hEq)).2
    have hmin : isMinimized (minimizeTile st id).tiles id = true := by
      simp only [minimizeTile, hmem, ↓reduceIte]
      exact isMinimized_setTileMinimized_self hmem
    have hfalse := isMinimized_eq_false_of_isShown hsh
    rw [hmin] at hfalse
    cases hfalse

/-- **Theorem 15**: `closeTile` removes `id` from every collection (`tiles`, `mru`, `order`,
    `freeform.z`, `freeform.maximized`, and `focusedId`). -/
theorem close_removes_everywhere (st : WorkspaceState) (h : st.WellFormed) (id : Nat) :
    let st' := closeTile st id
    id ∉ tileIds st'.tiles ∧
    id ∉ st'.mru ∧
    id ∉ st'.order ∧
    id ∉ st'.freeform.z ∧
    id ∉ st'.freeform.maximized ∧
    st'.focusedId ≠ some id := by
  have hwf := closeTile_preserves_wf st h id
  have hnotTile : id ∉ tileIds (closeTile st id).tiles := by
    dsimp only [closeTile]
    by_cases hmem : id ∈ tileIds st.tiles
    · simp only [hmem, ↓reduceIte]
      rw [tileIds_filter_ne]
      simp
    · simp [hmem]
  refine ⟨hnotTile, ?_, ?_, ?_, ?_, ?_⟩
  · intro hm; exact hnotTile (hwf.mruPerm.mem_iff.mp hm)
  · intro hm; exact hnotTile (hwf.orderPerm.mem_iff.mp hm)
  · intro hm; exact hnotTile (hwf.zSubset id hm)
  · intro hm; exact hnotTile (mem_tileIds_of_isShown (hwf.maxValid id hm))
  · intro hf
    have hsh := (firstShown_mem (hwf.focusedEq ▸ hf)).2
    exact hnotTile (mem_tileIds_of_isShown hsh)

end QuttyFormal.WorkspaceState
