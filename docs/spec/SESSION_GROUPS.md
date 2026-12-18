# Spec: session groups in the chat page's list

**Status: BUILT** for the web build and the extension's chat page (2026-12-16). NOT built: the phone app (a separate
PR) and any sync between devices. Per device only: see "Out of scope".

## What it is

Browser tab groups, for the sessions in the chat page's list. A group has a name, one of the browser's nine colours
(drawn as the small rounded square a browser tab group uses, never a circle, which reads as a row's status dot), a
folded or open state and an ordered list of sessions. Sessions from different runtimes may share a group, as they
share Pinned. A grouped session leaves its runtime's section and is drawn under its group's header, between Pinned and
the runtimes.

The header is the new-chat page's tab picker's group header, drawn by one component (`group-box.tsx`, `GroupBox`):
the same colour dot and arm, count and chevron, with the same fold animation. The colours are that picker's
`GROUP_COLOR` (`tab-tree.ts`): grey, blue, red, yellow, green, pink, purple, cyan, orange. No colour is added; a new
one would be a change to `mobile/` too.

## The data

```
SessionGroup { id, name, color, folded, keys }
```

`id` is random (`g` plus eight base-36 characters). `name` is person-written text, at most 40 characters, whitespace
collapsed, empty allowed (drawn as "Unnamed group", the picker's word). `keys` are full session keys, `runtime:hash`,
in the order they are drawn; a key is split on the LAST colon when its runtime is wanted (`runtimeOfKey`). A key is in
at most one group. The groups themselves are an ordered array, drawn in the order they were made. The rules are
`src/chat/session-groups.ts`, which is pure and imports only `src/chat/pin-order.ts` (itself import-free, and already
shared with the phone), so the phone's bundle can take it.

Bounds, on read as well as on write: 30 groups, 300 members each. A stored value of another shape, or with a `v`
other than 1, reads as no groups (see "The upgrade").

## Where it is stored

This device's preferences, key `view.sessionGroups` (`{ v: 1, groups }`), through the same `PlatformPrefs` the pins
and the runtime folds use (`view-mode.tsx`, `sessionGroups` and `editGroups`). Declared in the state registry
(`chat.sessionGroups`, scope `browser`, realm `page`, audience `never`, no `read`): the declaration is the statement
that nothing reads it for a model or the inspector. The stored value holds session keys (`runtime:hash`) in the clear,
as the pins do.

A group's name, colour, fold and membership never reach a runtime, the hub, another device, a backup or sync, an
export, or anything a model reads. There is no contract command, no runtime change and no hub change. The backup
inventory has no entry for the key, so a backup leaves it out, and the export code never names it; both are tests
(`tests/session-groups.test.mjs`).

## Search

The search page draws results UNGROUPED, as it draws them ungrouped from Pinned: one flat list, newest first, each
row with its date, because a search answers "which session", and a session found must open the same from wherever it
was filed. A grouped session is found like any other, once, and the list beside the page still shows it in its
group. (`tests/e2e/chat-web.spec.mjs`, "a grouped session found by search".)

## Where a session is drawn

One rule (`homeOf`), first match wins:

1. Needs you (a pending approval): the row is up there, as before.
2. Pinned (this device's pin or the runtime's): the row is in Pinned. A session that is pinned and grouped is drawn
   once, in Pinned; the group still holds it, and it returns to its place in the group when it is unpinned.
3. In a group: under the group's header, however old it is, as a pinned session is. It does not count among "N older".
4. Otherwise its runtime's section, recent, or behind "N older".

The rest of a runtime's section keeps its order: a group only takes rows out. A group with no row to draw (every
member pinned, up in Needs you, or not in the list) draws no header at all.

## Joining, leaving, the empty group

- Joining a group puts the session at a place among the group's drawn rows, and takes it out of any other group. A
  member the list is not drawing keeps its slot (as `placePins` does for pins).
- Leaving returns the session to its runtime's section. It is never deleted or changed on the runtime.
- Ungrouping dissolves the group and keeps every session.
- A group left with no members is removed, as Chrome does, and it is removed from storage at once. A group whose
  members are all merely not drawn is not empty: it stays stored.

### A member that is gone

Membership is by key and nothing is checked against the runtime on read.

- Session deleted from this device: the key is removed from its group (`forgetInGroups`, beside `dropPin`), and the
  group goes with its last member.
- Session archived, deleted by another device, expired by the runtime, runtime unpaired or unreachable: the key
  stays stored and draws nothing, like a pin whose session is gone. If the session comes back (unarchived, the
  runtime re-paired or online again) it is where it was. A stored group whose every member is gone draws no header and
  stays stored for the same reason. Such a GHOST group has no header and no drawn member, so it is seen and removed in
  one place: the "Add to group…" page of ANY session's menu lists EVERY stored group, a ghost marked "not in the
  list", and its "Manage groups…" page has a "Remove <name>" row for each, which dissolves the group (its sessions are
  untouched). A ghost counts against the 30.

## The bounds

30 groups and 300 members a group. Past either, the person is told in a plain sentence, as a notice (`ChatStore.notify`,
the one a refused pin uses), and nothing changes: "New group…" at the 31st group says to remove one under Manage groups,
and joining a full group, by menu or by drag, says the group is full. Reading a stored value that is over a bound keeps
the FIRST 30 valid groups and the first 300 members of each, in order, and the read alone never writes the cut back:
storage keeps what it had until the next edit.

## Dragging

One drag system: `pin-reorder.ts`, extended. Pinned, every group and every runtime section run it.

- Mouse: press and move 5 px. Touch: long press (350 ms), then drag; a quick swipe still scrolls. Escape cancels.
- Over its own group, a row reorders inside it, with the same sliding rows as Pinned.
- Over another group (its header or its rows), a row joins it at the place under the pointer: the group's outline
  lights in its colour and a GAP opens at that place, as in a browser's tab strip. The group's rows from that place
  down, and everything below the group, slide down by the dragged row's height; the rows below the dragged row in the
  section it came from, and everything below that section, slide up by the same, so the gap it left closes and nothing
  below both moves. This is the transform-then-commit mechanism of Pinned's reorder (`translateY` while the pointer is
  down, the settle curve, transforms cleared in the layout effect of the render that draws the result). On the drop
  the row eases into the gap and then the list is drawn with it there. Over a FOLDED group (header only) no gap opens
  and it joins at the end.
- Over the list outside any group, a row leaves its group: the gap it left closes. It lands in its own runtime's
  section, which is not necessarily under the pointer, so no gap opens there and the row settles in at once. Over
  Pinned and Needs you the drop is refused: nothing moves, and the row settles back.
- With `prefers-reduced-motion: reduce` nothing slides or eases: the gap appears and closes at once.
- A runtime section's own order is the runtime's (newest first): its rows can be carried to a group, not reordered.
- Groups themselves are not draggable in this version; they stay in the order they were made.

## Keyboard and menus, the way without a drag

- Alt+ArrowUp and Alt+ArrowDown move a row inside its group, as in Pinned.
- Alt+ArrowUp or Alt+ArrowDown past the first or last row of a group takes the row out of the group.
- Alt+ArrowUp on the first row of a runtime's section, when a group is drawn immediately above it, adds the row to
  the end of that group.
- At the refused edges the keys never reach across Pinned or Needs you. Alt+ArrowUp from the first row of the first
  group, with Pinned above it, takes the row OUT of the group and never pins it. Alt+ArrowUp on the first row of a
  runtime's section with Pinned or another runtime above it, and Alt+ArrowDown on the last row of the list, do nothing.
- A row's menu, and the open session's menu, have "Add to group…" (a second page: the groups, the session's own
  ticked, "New group…", which asks for a name and a colour, and "Manage groups…") and, for a member, "Remove from
  group".
- A group header's `⋮` has "Rename…", "Colour…" (the nine) and "Ungroup". The header itself is a button: it folds
  and unfolds.

Every drag action has one of these.

## Rows glide when they change section

A session that moves to another section (leaves or joins a group, its group dissolved, Pinned and unpinned, into or out
of Needs you) does not jump: every row still on screen glides from its old place to its new one on the list's settle
curve, a FLIP (`list-flip.ts`, `useListFlip`), and a dissolved group's header fades away where it stood, on a copy of
it. A change of order alone (a session moved up the list by a new message) animates nothing. A drop or keyboard move
has already moved the rows by hand and is not animated twice (`suppressFlip`). With reduced motion nothing animates.

## The header's context menu

Right-clicking a group's header opens the menu of its `⋮` (Rename…, Colour…, Ungroup) at the pointer, and the default
browser menu is prevented there only. The ContextMenu key and Shift+F10 on the focused header do the same (the
browser raises `contextmenu` for them from the header's own place); the `⋮` button stays for pointer and touch. No
other element of the list has a context menu.

## What a folded group says

A folded group's rows are shut and inert, so its header says what they would: a dot in the group's colour, pulsing
while a member is running or waiting, still when only unread ones are inside, and the header button's accessible name
carries the counts ("Boxes, 2 sessions, 1 running, 1 unread").

## The name is person-written text

Drawn as a text node, never parsed as markup or markdown. The cut-off tip is `cursorTipPlain`, not `cursorTipOn`. The
field is capped at 40 characters and a stored name is cleaned and capped again on read.

## The upgrade

A device with nothing stored under `view.sessionGroups` (every device before this) reads no groups, and its list is
drawn exactly as it was; a stored value of another shape reads the same, and so does one with a `v` other than 1 (a
later version's). Such a value is not overwritten by reading it; the first time the person edits a group on this
device, the edit is written as `v: 1` over it. `tests/session-groups.test.mjs` has the row.

## What the phone will need later (a separate PR)

`session-groups.ts` and `GROUP_COLOR` are import-safe for Metro. The phone's own list (`mobile/src/screens/ListScreen`)
needs: the same storage as its other device preferences, a section per group between Pinned and the machines, a
sheet for "Add to group", and long-press drag in its own list library or the menu alone. The phone is another device:
its groups would be its own.

## Out of scope

Syncing groups between devices. It would need a runtime command (`session.group`, a group record held and pushed like
a pin), a decision on whose group a runtime-held record is, and a contract version; none is built, and a group made on
one device does not appear on another. Also not here: dragging groups to reorder them, nesting, a group's own pin,
and a group opened as a view.
