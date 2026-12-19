// session-groups.ts — the rules for SESSION GROUPS, the chat page's answer to browser tab groups: a named, coloured,
// foldable bundle of sessions drawn between Pinned and the runtimes' sections. Pure, importing only `pin-order.ts`
// (which imports nothing), so the phone's Metro bundle can take it later (docs/spec/SESSION_GROUPS.md); the page's
// store and its drawing are `view-mode.tsx` and `session-list.tsx`.
//
// Membership is by SESSION KEY (`runtime:hash`, split on the LAST colon) and is this device's alone: nothing here is
// ever sent to a runtime, a hub, a backup or an export.

import { placePins } from "./pin-order";

/** The browser's tab-group colour names, the ones the tab picker draws (`GROUP_COLOR`, tab-tree.ts). */
export const GROUP_COLOR_NAMES = ["grey", "blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange"] as const;
/** One of `GROUP_COLOR_NAMES`. */
export type GroupColorName = typeof GROUP_COLOR_NAMES[number];

/** The longest a group's name may be, in characters. The name is person-written text, drawn as a text node and cut with an ellipsis. */
export const GROUP_NAME_MAX = 40;
/** How many groups a device keeps, and how many members one holds: bounds on what a hand-edited or runaway store can make the list draw. */
export const MAX_GROUPS = 30, MAX_MEMBERS = 300;

/** One group, as stored. `keys` is its members' order, top to bottom. */
export interface SessionGroup {
    id: string;
    name: string;
    color: GroupColorName;
    folded: boolean;
    keys: string[];
}

/** A group's name as it is kept: whitespace collapsed, trimmed, capped. */
export const cleanName = (s: string): string => s.replace(/\s+/g, " ").trim().slice(0, GROUP_NAME_MAX);

const isColor = (c: unknown): c is GroupColorName => (GROUP_COLOR_NAMES as readonly unknown[]).includes(c);

/**
 * The stored groups, keeping only what this code wrote. Absent, of another shape or of another version (`v` not 1, as a
 * later version may write) is NO groups, which is a device from before groups existed: its list is drawn exactly as it
 * was. A key held by two groups stays in the first; a group left with no members is dropped (the empty-group rule); a
 * colour that is not one of the nine becomes grey.
 */
export function groupsFrom(raw: unknown): SessionGroup[] {
    const o0 = raw as { v?: unknown; groups?: unknown } | null;
    if (o0?.v !== 1) return [];
    const list = o0.groups;
    if (!Array.isArray(list)) return [];
    const seenId = new Set<string>(), seenKey = new Set<string>();
    const out: SessionGroup[] = [];
    for (const g of list) {
        // The FIRST `MAX_GROUPS` that are valid, in order. Reading never writes the cut back: storage keeps what it had.
        if (out.length >= MAX_GROUPS) break;
        const o = g as Partial<SessionGroup> | null;
        if (!o || typeof o.id !== "string" || !o.id || seenId.has(o.id) || !Array.isArray(o.keys)) continue;
        const keys = o.keys.filter((k): k is string => typeof k === "string" && k.includes(":") && !seenKey.has(k)).slice(0, MAX_MEMBERS);
        keys.forEach((k) => seenKey.add(k));
        if (!keys.length) continue;
        seenId.add(o.id);
        out.push({ id: o.id, name: typeof o.name === "string" ? cleanName(o.name) : "", color: isColor(o.color) ? o.color : "grey", folded: o.folded === true, keys: [...new Set(keys)] });
    }
    return out;
}

/** Is the device at the most groups it keeps? A new group is then refused, and the person told (`session-groups-ui.tsx`). */
export const groupsFull = (groups: readonly SessionGroup[]): boolean => groups.length >= MAX_GROUPS;

/** Is group `id` at the most members it holds, with `key` not yet among them? Joining is then refused, and the person told. */
export const groupFull = (groups: readonly SessionGroup[], id: string, key: string): boolean => {
    const g = groups.find((x) => x.id === id);
    return !!g && !g.keys.includes(key) && g.keys.length >= MAX_MEMBERS;
};

/** What is written for `groups`. */
export const groupsToStore = (groups: readonly SessionGroup[]): { v: 1; groups: SessionGroup[] } => ({ v: 1, groups: groups.map((g) => ({ ...g, keys: [...g.keys] })) });

/** The runtime half of a session key: split on the LAST colon, because a runtime id may hold colons and a hash never does. */
export const runtimeOfKey = (key: string): string => key.slice(0, key.lastIndexOf(":"));

/** The group holding `key`, or undefined. */
export const groupOf = (groups: readonly SessionGroup[], key: string): SessionGroup | undefined => groups.find((g) => g.keys.includes(key));

/** Groups with every empty one removed: a group is its members, as in the browser. */
const pruned = (groups: SessionGroup[]): SessionGroup[] => groups.filter((g) => g.keys.length > 0);
const without = (groups: readonly SessionGroup[], key: string): SessionGroup[] => groups.map((g) => (g.keys.includes(key) ? { ...g, keys: g.keys.filter((k) => k !== key) } : g));

/**
 * `key` joins group `id` at place `at` among the members the list is SHOWING (`shown`, in the order they are drawn),
 * leaving whichever group held it. A member the list is not showing (its runtime offline, its row pinned or up in
 * "Needs you") keeps its slot, as a pin does (`placePins`). `at` is clamped; absent means the end. A group left empty
 * by the move is removed. An unknown group changes nothing.
 */
export function joinGroup(groups: readonly SessionGroup[], id: string, key: string, shown: readonly string[] = [], at?: number): SessionGroup[] {
    const target = groups.find((g) => g.id === id);
    if (!target) return [...groups];
    if (!target.keys.includes(key) && target.keys.length >= MAX_MEMBERS) return [...groups];
    const visible = shown.filter((k) => k !== key && target.keys.includes(k));
    visible.splice(Math.max(0, Math.min(at ?? visible.length, visible.length)), 0, key);
    const base = without(groups, key);
    return pruned(base.map((g) => (g.id === id ? { ...g, keys: placePins(g.keys, visible).slice(0, MAX_MEMBERS) } : g)));
}

/** A new group holding `key`, drawn after the others. The id is the caller's (it is random, so it is passed in). */
export function newGroup(groups: readonly SessionGroup[], g: { id: string; name: string; color: GroupColorName }, key: string): SessionGroup[] {
    if (groups.length >= MAX_GROUPS || groups.some((x) => x.id === g.id)) return [...groups];
    return [...without(groups, key), { id: g.id, name: cleanName(g.name), color: isColor(g.color) ? g.color : "grey", folded: false, keys: [key] }].filter((x) => x.keys.length > 0);
}

/** `key` leaves its group (and a group it leaves empty goes). The session returns to its runtime's section. */
export const leaveGroup = (groups: readonly SessionGroup[], key: string): SessionGroup[] => pruned(without(groups, key));

/** The group is dissolved; its sessions are untouched and return to their runtimes' sections. */
export const ungroup = (groups: readonly SessionGroup[], id: string): SessionGroup[] => groups.filter((g) => g.id !== id);

/** Change one group's name, colour or fold. */
export function editGroup(groups: readonly SessionGroup[], id: string, patch: { name?: string; color?: GroupColorName; folded?: boolean }): SessionGroup[] {
    return groups.map((g) => (g.id !== id ? g : {
        ...g,
        ...(patch.name != null ? { name: cleanName(patch.name) } : {}),
        ...(patch.color && isColor(patch.color) ? { color: patch.color } : {}),
        ...(patch.folded != null ? { folded: patch.folded } : {}),
    }));
}

/** The order of group `id`'s members once the ones the list shows are in `shown` order (after a drag or Alt+arrow). */
export const reorderGroup = (groups: readonly SessionGroup[], id: string, shown: readonly string[]): SessionGroup[] =>
    groups.map((g) => (g.id === id ? { ...g, keys: placePins(g.keys, shown) } : g));

/** Where a session is drawn. */
export type Home = "needs" | "pinned" | "group" | "runtime" | "older";

/**
 * Which section draws a session. The order is the rule: what waits on you is above everything; a pin outranks a group
 * (a session pinned and grouped shows ONCE, in Pinned, and goes back to its group when unpinned); a grouped session
 * stays in its group however old it is, as a pinned one does; the rest are the runtime's, recent or "older".
 */
export function homeOf(s: { needs: boolean; pinned: boolean; grouped: boolean; recent: boolean }): Home {
    if (s.needs) return "needs";
    if (s.pinned) return "pinned";
    if (s.grouped) return "group";
    return s.recent ? "runtime" : "older";
}

/** A group with the rows it draws, in its own order. A group with no row to draw is not in the result. */
export interface DrawnGroup<T> { group: SessionGroup; rows: T[] }

/** The groups to draw, each with its members that are `rows` (the sessions that belong in a group's section), by stored order, groups in stored order. */
export function drawnGroups<T>(groups: readonly SessionGroup[], rows: readonly T[], keyOf: (r: T) => string): DrawnGroup<T>[] {
    const byKey = new Map(rows.map((r) => [keyOf(r), r]));
    const out: DrawnGroup<T>[] = [];
    for (const g of groups) {
        const mine = g.keys.flatMap((k) => (byKey.has(k) ? [byKey.get(k)!] : []));
        if (mine.length) out.push({ group: g, rows: mine });
    }
    return out;
}

/** What a collapsed group's header says about what it holds: how many are running, waiting or unread. */
export interface Attention { live: number; unread: number }

/** Count what inside a group wants a look, from its drawn rows. A folded group draws this on its header. */
export function attentionOf<T>(rows: readonly T[], is: { live: (r: T) => boolean; unread: (r: T) => boolean }): Attention {
    return { live: rows.filter(is.live).length, unread: rows.filter(is.unread).length };
}
