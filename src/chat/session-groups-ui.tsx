// session-groups-ui.tsx — what a person touches to make and manage SESSION GROUPS: the "Add to group" pages of a row's
// menu, the group's own `⋮` menu (rename, colour, ungroup), and the dialog that names a new group. The rules are
// `session-groups.ts`; where they are kept is `view-mode.tsx`; the list that draws them is `session-list.tsx`.

import { signal } from "@preact/signals";
import { useEffect, useRef, useState } from "preact/hooks";
import type { SessionGroup, GroupColorName } from "./session-groups";
import { GROUP_COLOR_NAMES, GROUP_NAME_MAX, cleanName, editGroup, groupOf, joinGroup, leaveGroup, newGroup, ungroup } from "./session-groups";
import { editGroups, newGroupId, sessionGroups } from "./view-mode";
import { GROUP_COLOR } from "./tab-tree";
import { MenuItem } from "./menu";
import { Dialog } from "../sidebar/dialog";
import { IconBack, IconClose, IconCompose, IconMore, IconPlus, IconTab, IconTrash } from "../sidebar/icons";
import { useDismissAt } from "../sidebar/use-dismiss";

/** What the group dialog is open for, or null: a NEW group that `key`'s session is the first member of, or the name of an existing one. */
const naming = signal<{ mode: "new"; key: string } | { mode: "rename"; id: string } | null>(null);

/** Open the dialog that makes a new group around session `key`. */
export const openNewGroup = (key: string): void => { naming.value = { mode: "new", key }; };

/** The name a group is shown under: the one it was given, else a plain "Unnamed group" (the tab picker's word). */
export const groupTitle = (g: Pick<SessionGroup, "name">): string => g.name || "Unnamed group";

/** The colour swatch's dot, in the browser's palette. */
export const GroupDot = ({ color }: { color: string }) => <span class="sg-dot" aria-hidden="true" style={{ "--gc": GROUP_COLOR[color] ?? "var(--fg-faint)" }} />;

/** Put session `key` in group `id` at the end, or at place `at` among `shown` (the keys the group is drawing). */
export const addToGroup = (key: string, id: string, shown: readonly string[] = [], at?: number): void => editGroups((g) => joinGroup(g, id, key, shown, at));

/**
 * The rows of a session's menu that concern groups, as the SECOND PAGE of that menu: a back row, each group (the one the
 * session is in ticked), and "New group…". Joining and leaving here are the keyboard- and touch-reachable twins of the
 * drag, which is never the only way.
 */
export function GroupPage({ sessionKey, onBack, onPicked }: { sessionKey: string; onBack: () => void; onPicked: () => void }) {
    const groups = sessionGroups.value;
    const mine = groupOf(groups, sessionKey);
    return (
        <>
            <MenuItem icon={<IconBack />} label="Back" onPick={onBack} />
            {groups.map((g) => (
                <MenuItem key={g.id} icon={<GroupDot color={g.color} />} label={groupTitle(g)} on={g.id === mine?.id}
                    onPick={() => { onPicked(); if (g.id !== mine?.id) addToGroup(sessionKey, g.id); }} />
            ))}
            <MenuItem icon={<IconPlus />} label="New group…" onPick={() => { onPicked(); openNewGroup(sessionKey); }} />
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
    const group = n?.mode === "rename" ? sessionGroups.value.find((g) => g.id === n.id) : undefined;
    const [text, setText] = useState("");
    const [color, setColor] = useState<GroupColorName>("blue");
    const field = useRef<HTMLInputElement>(null);
    useEffect(() => {
        if (!n) return;
        setText(group?.name ?? "");
        // The next colour the device has not used yet, as the browser does, so two new groups differ at a glance.
        if (n.mode === "new") setColor(GROUP_COLOR_NAMES.find((c) => !sessionGroups.value.some((g) => g.color === c)) ?? "blue");
        requestAnimationFrame(() => field.current?.select());
    }, [n]);
    if (!n || (n.mode === "rename" && !group)) return null;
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

/** A group header's `⋮` and its menu: rename, colour, ungroup (which keeps every session). */
export function GroupMenuButton({ group }: { group: SessionGroup }) {
    const m = openGroupMenu.value;
    const at = m?.id === group.id ? m : null;
    const btn = useRef<HTMLButtonElement>(null);
    const menu = useRef<HTMLDivElement>(null);
    const set = (v: { top: number; left: number; page: "main" | "colour" } | null) => { openGroupMenu.value = v ? { id: group.id, ...v } : (openGroupMenu.value?.id === group.id ? null : openGroupMenu.value); };
    useEffect(() => {
        if (!at) return;
        const close = () => set(null);
        const onDown = (e: Event) => { const t = e.target as Node; if (!menu.current?.contains(t) && !btn.current?.contains(t)) close(); };
        const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { close(); btn.current?.focus(); } };
        document.addEventListener("pointerdown", onDown);
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", close);
        document.addEventListener("scroll", close, true);
        return () => { document.removeEventListener("pointerdown", onDown); document.removeEventListener("keydown", onKey); window.removeEventListener("resize", close); document.removeEventListener("scroll", close, true); };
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
