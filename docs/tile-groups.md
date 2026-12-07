# Tile groups

A tile is a tab: every tile (a terminal, a Coding tile, a web tile, a Source
Control tile) has a chip in the switcher bar, as a browser tab has. Tile groups
are the browser's tab groups for those chips: a name and a colour for a set of
tiles, whose chips sit together behind a label chip.

## Making and changing a group

Everything goes through menus; there are no new shortcuts.

- **Right-click a chip or a tile's header**: _Add to New Group…_ (asks for a
  name and a colour), _Add to Group: <name>_ for each other group, and _Remove
  from Group_ when the tile is in one. One tile at a time.
- **Drag a chip** onto a group's label or one of its chips to add it; drag a
  member's chip anywhere else in the bar to take it out.
- **Right-click a group's label** for its menu:
  - _Collapse Group_ / _Expand Group_
  - _Rename Group…_ (its name and colour)
  - _Colour: Red / Orange / Yellow / Green / Blue / Purple_: the colours are the
    theme's own tints, so a group reads in every theme and follows a theme
    switch.
  - _Move Group to <window>_ and _Move Group to New Window_ (desktop app): the
    group's tiles move one by one, as a tile's _Move to_ does (terminals keep
    their shells, Coding tiles their agents, web tiles reload their pages), and
    arrive as the same group, with its name and colour.
  - _Save Group as Layout…_: the window's _Save Layout…_, limited to the group's
    tiles; the layout keeps the group.
  - _Ungroup_: the group goes, its tiles stay.
  - _Close Group_: closes every tile in it; it asks first when one of them runs
    a shell or an agent.
- **Window → Groups** (the native menu bar) lists the groups; picking one
  collapses or expands it.

## Collapsing

Clicking a group's label collapses it: every member is minimized (the usual
Minimize: its shell or page keeps running) and the bar shows only the label,
with how many tiles it holds. Clicking it again expands the group: the tiles the
collapse put away come back into the layout in the places they had (a member
that was already minimized stays minimized); the focused tile keeps the focus.

Showing any member some other way (the Window menu's tile list, ⌘1–⌘9, a click
on a notification) expands its group first. A tile added to a collapsed group is
minimized with it.

The tiled patterns and the free-form view treat grouped tiles as any others;
only collapsing changes what is laid out. There are no per-group layouts.

## Links

A link a web tile opens in a new tile (a page's `target="_blank"` link or popup,
the bookmarks bar's ⌘-click or middle click, the page menu's _Open Link in New
Tile_) opens right after it, in its group when it has one.

## What is kept

- **The session** (lib/workspace/session.ts): each tile's group and each group's
  name, colour and collapsed state are in the workspace snapshot, so a reload, a
  reopened window and a relaunch bring the groups back.
- **Saved layouts** (lib/workspace/arrangement.ts): each tile keeps its group
  (`group: "g1"`) and the layout keeps the groups' names and colours; opening it
  makes the groups again.

Both are checked on the way in: an unknown group, a group without tiles, a name
that is empty or too long, a colour that is not a tint, are dropped or fixed.

## Skins

`[data-part="chip-group"]` (with `[data-group-color]`, `[data-collapsed]` and
`.is-drop-target`) and `[data-part="chip-group-label"]`; a member's chip has
`.is-grouped`. See [skins.md](skins.md).
