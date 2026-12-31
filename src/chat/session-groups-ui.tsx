// session-groups-ui.tsx — what a person touches to make and manage SESSION GROUPS: the "Add to group" pages of a row's
// menu, the group's own `⋮` menu (rename, colour, ungroup), and the dialog that names a new group. The rules are
// `session-groups.ts`; where they are kept is `view-mode.tsx`; the list that draws them is `session-list.tsx`.

import { signal } from "@preact/signals";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { SessionGroup, GroupColorName } from "./session-groups";
import { GROUP_COLOR_NAMES, GROUP_NAME_MAX, MAX_GROUPS, MAX_MEMBERS, cleanName, editGroup, groupFull, groupOf, groupsFull, joinGroup, leaveGroup, newGroup, ungroup } from "./session-groups";
import type { ChatStore } from "./chat-store";
import { editGroups, newGroupId, sessionGroups } from "./view-mode";
import { GROUP_COLOR } from "./tab-tree";
import { closeOnAnchorScroll, MenuItem } from "./menu";
import { Dialog } from "../sidebar/dialog";
import { IconBack, IconClose, IconCompose, IconMore, IconPlus, IconTab, IconTrash } from "../sidebar/icons";
import { useDismissAt } from "../sidebar/use-dismiss";

/** What the group dialog is open for, or null: a NEW group that `key`'s session is the first member of, or the name of an existing one. */
const naming = signal<{ mode: "new"; key: string } | { mode: "rename"; id: string } | null>(null);

/** What the person is told when a bound is hit: a plain sentence as a notice, never a silent no-op. */
export const TOO_MANY_GROUPS = `This device keeps at most ${MAX_GROUPS} groups. Remove one under Add to group, Manage groups, then make this one.`;
/** The sentence for a group already at its most members. */
export const TOO_MANY_MEMBERS = `A group holds at most ${MAX_MEMBERS} sessions. Take one out of it, or use another group.`;

/** Open the dialog that makes a new group around session `key`; at the most groups, say so instead. */
export function openNewGroup(store: ChatStore, key: string): void {
    if (groupsFull(sessionGroups.value)) { store.notify(TOO_MANY_GROUPS, "error"); return; }
    naming.value = { mode: "new", key };
}

/** The name a group is shown under: the one it was given, else a plain "Unnamed group" (the tab picker's word). */
export const groupTitle = (g: Pick<SessionGroup, "name">): string => g.name || "Unnamed group";

/** The colour swatch's dot, in the browser's palette. */
export const GroupDot = ({ color }: { color: string }) => <span class="sg-dot" aria-hidden="true" style={{ "--gc": GROUP_COLOR[color] ?? "var(--fg-faint)" }} />;

/** Put session `key` in group `id` at the end, or at place `at` among `shown` (the keys the group is drawing). */
export function addToGroup(store: ChatStore, key: string, id: string, shown: readonly string[] = [], at?: number): void {
    if (groupFull(sessionGroups.value, id, key)) { store.notify(TOO_MANY_MEMBERS, "error"); return; }
    editGroups((g) => joinGroup(g, id, key, shown, at));
}

/**
 * The rows of a session's menu that concern groups, as the SECOND PAGE of that menu: a back row, EVERY stored group (the
 * session's own ticked), "New group…", and "Manage groups…". A group that draws nothing (its sessions deleted, archived,
 * or on a runtime that is gone) is listed here too, marked "not in the list", because this page is the one place such a
 * group can be seen, and it counts against the bound. "Manage groups…" is the page that removes any of them. Joining and
 * leaving here are the keyboard- and touch-reachable twins of the drag, which is never the only way.
 */
export function GroupPage({ store, sessionKey, onBack, onPicked }: { store: ChatStore; sessionKey: string; onBack: () => void; onPicked: () => void }) {
    const [manage, setManage] = useState(false);
    const groups = sessionGroups.value;
    const mine = groupOf(groups, sessionKey);
    const listed = new Set(store.listed().map((s) => `${s.id.runtime}:${s.id.hash}`));
    const shown = (g: SessionGroup) => g.keys.some((k) => listed.has(k));
    if (manage) {
        return (
            <>
                <MenuItem icon={<IconBack />} label="Back" onPick={() => setManage(false)} />
                {groups.map((g) => (
                    <MenuItem key={g.id} icon={<GroupDot color={g.color} />} label={`Remove ${groupTitle(g)}`} detail={shown(g) ? undefined : "not in the list"}
                        onPick={() => editGroups((all) => ungroup(all, g.id))} />
                ))}
            </>
        );
    }
    return (
        <>
            <MenuItem icon={<IconBack />} label="Back" onPick={onBack} />
            <MenuItem icon={<IconPlus />} label="New group…" onPick={() => { onPicked(); openNewGroup(store, sessionKey); }} />
            {groups.length ? <MenuItem icon={<IconTrash />} label="Manage groups…" onPick={() => setManage(true)} /> : null}
            {groups.map((g) => (
                <MenuItem key={g.id} icon={<GroupDot color={g.color} />} label={groupTitle(g)} detail={shown(g) ? undefined : "not in the list"} on={g.id === mine?.id}
                    onPick={() => { onPicked(); if (g.id !== mine?.id) addToGroup(store, sessionKey, g.id); }} />
            ))}
        </>
    );
}

/** "Add to group ›" and, where the session is in one, "Remove from group": the group rows of a session's main menu page. */
export function GroupRows({ sessionKey, onOpen, onPicked }: { sessionKey: string; onOpen: () => void; onPicked: () => void }) {
    const mine = groupOf(sessionGroups.value, sessionKey);
    return (
        <>
            <MenuItem icon={<IconTab />} label={mine ? "Move to group…" : "Add to group…"} detail={mine ? groupTitle(mine) : undefined} onPick={onOpen} />
            {mine ? <MenuItem icon={<IconClose />} label="Remove from group" onPick={() => { onPicked(); editGroups((g) => leaveGroup(g, sessionKey)); }} /> : null}
        </>
    );
}

/** Forget session `key` everywhere in the groups: a session deleted from here has no more business in one. */
export const forgetInGroups = (key: string): void => { if (groupOf(sessionGroups.value, key)) editGroups((g) => leaveGroup(g, key)); };

/**
 * The dialog that names a group: a field (capped at {@link GROUP_NAME_MAX}) and, for a new group, its colour. Mounted
 * once by the page. An empty name is allowed, as in the browser: the group is then "Unnamed group".
 */
export function GroupDialog() {
    const n = naming.value;
    if (!n || (n.mode === "rename" && !sessionGroups.value.some((g) => g.id === n.id))) return null;
    // Keyed by what it was opened for, so the fields START from the group (state set in an effect would land after
    // a fast typist's first keystrokes and overwrite them).
    return <GroupDialogBody key={n.mode === "new" ? `new:${n.key}` : n.id} n={n} />;
}

function GroupDialogBody({ n }: { n: NonNullable<typeof naming.value> }) {
    const group = n.mode === "rename" ? sessionGroups.value.find((g) => g.id === n.id) : undefined;
    const [text, setText] = useState(group?.name ?? "");
    // The next colour the device has not used yet, as the browser does, so two new groups differ at a glance.
    const [color, setColor] = useState<GroupColorName>(() => GROUP_COLOR_NAMES.find((c) => !sessionGroups.value.some((g) => g.color === c)) ?? "blue");
    const field = useRef<HTMLInputElement>(null);
    // A layout effect: a frame later, what the person had typed by then was selected, and the next key replaced it.
    useLayoutEffect(() => { field.current?.select(); }, []);
    const close = () => { naming.value = null; };
    const go = () => {
        if (n.mode === "new") editGroups((g) => newGroup(g, { id: newGroupId(), name: text, color }, n.key));
        else editGroups((g) => editGroup(g, n.id, { name: text }));
        close();
    };
    return (
        <Dialog onClose={close} labelledBy="sg-h" initialFocus={field} onSubmit={go}>
            <h2 id="sg-h">{n.mode === "new" ? "New group" : "Rename group"}</h2>
            <input ref={field} class="chat-dialog-field" type="text" maxLength={GROUP_NAME_MAX} value={text} placeholder="Group name"
                aria-label="Group name" onInput={(e: any) => setText(e.target.value)} />
            {n.mode === "new" ? (
                <div class="sg-swatches" role="radiogroup" aria-label="Group colour">
                    {GROUP_COLOR_NAMES.map((c) => (
                        <button type="button" key={c} class="sg-swatch" role="radio" aria-checked={c === color} aria-label={c}
                            style={{ "--gc": GROUP_COLOR[c] }} onClick={() => setColor(c)} />
                    ))}
                </div>
            ) : null}
            <div class="chat-dialog-actions">
                <button type="button" class="btn" onClick={close}>Cancel</button>
                <button type="submit" class="btn primary">{n.mode === "new" ? "Create" : "Rename"}</button>
            </div>
        </Dialog>
    );
}

/** Which group's `⋮` menu is open, and where. One at a time, like the rows'. */
const openGroupMenu = signal<{ id: string; top: number; left: number; page: "main" | "colour" } | null>(null);

/**
 * Open group `id`'s menu at the pointer: what right-clicking its header does, and the ContextMenu key or Shift+F10 on the
 * focused header (the browser raises `contextmenu` for those too, from the header's own place). The same menu as the `⋮`.
 */
export function groupContextMenu(id: string): (e: MouseEvent) => void {
    return (e) => {
        e.preventDefault();
        openGroupMenu.value = { id, top: Math.min(e.clientY, window.innerHeight - 160), left: Math.max(8, Math.min(e.clientX, window.innerWidth - 200)), page: "main" };
    };
}

/** The ContextMenu key and Shift+F10 on a focused group header open its menu at the header, where the browser may not raise `contextmenu` for them. */
export function groupMenuKey(id: string): (e: KeyboardEvent) => void {
    return (e) => {
        if (e.key !== "ContextMenu" && !(e.shiftKey && e.key === "F10")) return;
        e.preventDefault();
        const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
        openGroupMenu.value = { id, top: Math.min(r.bottom, window.innerHeight - 160), left: Math.max(8, Math.min(r.left + 24, window.innerWidth - 200)), page: "main" };
    };
}

/** A group header's `⋮` and its menu: rename, colour, ungroup (which keeps every session). */
export function GroupMenuButton({ group }: { group: SessionGroup }) {
    const m = openGroupMenu.value;
    const at = m?.id === group.id ? m : null;
    const btn = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const set = (v: { top: number; left: number; page: "main" | "colour" } | null) => { openGroupMenu.value = v ? { id: group.id, ...v } : (openGroupMenu.value?.id === group.id ? null : openGroupMenu.value); };
    // Escape is heard from the step that draws the menu. The listeners below wait for the frame after it: a scroll still
    // queued from before the menu opened would close it at once.
    useLayoutEffect(() => {
        if (!at) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { set(null); btn.current?.focus(); } };
        document.addEventListener("keydown", onKey);
        return () => document.removeEventListener("keydown", onKey);
    }, [!!at]);
    useEffect(() => {
        if (!at) return;
        const close = () => set(null);
        const onDown = (e: Event) => { const t = e.target as Node; if (!menu.current?.contains(t) && !btn.current?.contains(t)) close(); };
        document.addEventListener("pointerdown", onDown);
        window.addEventListener("resize", close);
        const unscroll = closeOnAnchorScroll(close, () => btn.current, () => menu.current);
        return () => { document.removeEventListener("pointerdown", onDown); window.removeEventListener("resize", close); unscroll(); };
    }, [!!at]);
    const open = () => {
        const r = btn.current?.getBoundingClientRect();
        if (r) set({ top: r.bottom + 4, left: Math.max(8, r.right - 190), page: "main" });
    };
    const { at: shown, closing } = useDismissAt(at);
    const done = () => set(null);
    return (
        <>
            <button ref={btn} type="button" class={`sg-more chat-row-more hbtn${at ? " on" : ""}`} aria-label={`Options for group ${groupTitle(group)}`}
                aria-haspopup="menu" aria-expanded={!!at} onClick={(e) => { e.stopPropagation(); if (at) set(null); else open(); }}>
                <IconMore />
            </button>
            {shown ? (
                <div ref={menu} class={`chat-menu chat-row-menu${closing ? " leaving" : ""}`} role="menu" style={`top:${shown.top}px;left:${shown.left}px`}>
                    {shown.page === "colour" ? (
                        <>
                            <MenuItem icon={<IconBack />} label="Back" onPick={() => set({ top: shown.top, left: shown.left, page: "main" })} />
                            {GROUP_COLOR_NAMES.map((c) => (
                                <MenuItem key={c} icon={<GroupDot color={c} />} label={c[0].toUpperCase() + c.slice(1)} radio={{ on: c === group.color }}
                                    onPick={() => { done(); editGroups((g) => editGroup(g, group.id, { color: c })); }} />
                            ))}
                        </>
                    ) : (
                        <>
                            <MenuItem icon={<IconCompose />} label="Rename…" onPick={() => { done(); naming.value = { mode: "rename", id: group.id }; }} />
                            <MenuItem icon={<GroupDot color={group.color} />} label="Colour…" onPick={() => set({ top: shown.top, left: shown.left, page: "colour" })} />
                            <MenuItem icon={<IconTrash />} label="Ungroup" onPick={() => { done(); editGroups((g) => ungroup(g, group.id)); }} />
                        </>
                    )}
                </div>
            ) : null}
        </>
    );
}
