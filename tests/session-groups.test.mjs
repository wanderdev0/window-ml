// Session groups (src/chat/session-groups.ts, docs/spec/SESSION_GROUPS.md): what a group holds, how a session joins,
// leaves and is ordered in one, where each session is drawn, what survives a missing member, an old device's stored
// state, and that nothing of a group is ever collected by a backup, an export or a runtime. The gestures are tested
// in a browser (tests/e2e/chat-web.spec.mjs, "session groups").
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import {
    GROUP_COLOR_NAMES, GROUP_NAME_MAX, MAX_GROUPS, MAX_MEMBERS, attentionOf, cleanName, drawnGroups, editGroup, groupOf, groupsFrom, groupsToStore,
    homeOf, joinGroup, leaveGroup, newGroup, reorderGroup, runtimeOfKey, ungroup,
} from "../src/chat/session-groups.ts";
import { GROUP_COLOR } from "../src/chat/tab-tree.ts";
import { classify } from "../src/backup/backup-inventory.ts";
import { collectSettings } from "../src/backup/backup-settings.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const g = (id, keys, over = {}) => ({ id, name: id, color: "blue", folded: false, keys, ...over });
const ids = (groups) => groups.map((x) => `${x.id}:${x.keys.join(",")}`);

// --- the stored shape, and a device from before groups existed ---

test("UPGRADE: view state stored before groups existed loads with no groups, and the list is today's", () => {
    // What an older device has in `view.*`: no `view.sessionGroups` at all, or the key present with another shape.
    for (const old of [undefined, null, {}, [], "x", 3, { v: 1 }, { v: 1, groups: "no" }, { v: 1, groups: null }]) assert.deepEqual(groupsFrom(old), [], JSON.stringify(old));
    // A value a LATER version wrote (`v` not 1) reads as no groups too, however well-formed its groups look.
    const valid = [g("a", ["x:1"])];
    assert.equal(groupsFrom({ v: 1, groups: valid }).length, 1);
    for (const v of [undefined, 0, 2, "1", null]) assert.deepEqual(groupsFrom({ v, groups: valid }), [], `v = ${JSON.stringify(v)}`);
    // With no groups, every session's home is exactly what it was: pinned, needs you, else its runtime (recent or older).
    for (const needs of [false, true]) for (const pinned of [false, true]) for (const recent of [false, true]) {
        const was = needs ? "needs" : pinned ? "pinned" : recent ? "runtime" : "older";
        assert.equal(homeOf({ needs, pinned, grouped: false, recent }), was);
    }
    assert.deepEqual(drawnGroups([], [{ k: "a:1" }], (r) => r.k), []);
});

test("UPGRADE: a value a later version stored (v 2) loads as no groups, is not written back on read, and the first edit writes v 1 over it", async () => {
    const { installViewPrefs, sessionGroups, editGroups } = await import("../src/chat/view-mode.tsx");
    const later = { v: 2, groups: [g("a", ["x:1"]), g("b", ["y:2"])] };
    const writes = [];
    installViewPrefs({ get: (k) => (k === "view.sessionGroups" ? later : undefined), set: (k, v) => writes.push([k, v]) });
    assert.deepEqual(sessionGroups.value, []);
    assert.deepEqual(writes.filter(([k]) => k === "view.sessionGroups"), []);
    const mine = g("n", ["z:3"]);
    editGroups(() => [mine]);
    assert.deepEqual(writes.filter(([k]) => k === "view.sessionGroups"), [["view.sessionGroups", { v: 1, groups: [mine] }]]);
});

test("a stored value keeps only what this code wrote: bad entries, duplicates, empty groups, unknown colours and long names", () => {
    const raw = { v: 1, groups: [
        g("a", ["x:1", "x:2", "x:1"], { color: "chartreuse", name: `  ${"n".repeat(100)}  ` }),
        g("a", ["x:9"]),                      // same id as the first: dropped
        g("b", ["x:2", "y:3"]),               // x:2 is already in `a`: stays there
        g("c", []),                           // empty: dropped
        { id: "d", keys: "nope" }, null, 4,
        g("e", [7, "nocolon", "z:1"], { folded: "yes" }),
    ] };
    const out = groupsFrom(raw);
    assert.deepEqual(ids(out), ["a:x:1,x:2", "b:y:3", "e:z:1"]);
    assert.equal(out[0].color, "grey");
    assert.equal(out[0].name.length, GROUP_NAME_MAX);
    assert.equal(out[2].folded, false);
    assert.deepEqual(groupsFrom(groupsToStore(out)), out);
});

test("the stored value is bounded: groups, and members per group", () => {
    const many = Array.from({ length: MAX_GROUPS + 5 }, (_, i) => g(`g${i}`, [`r:${i}`]));
    assert.equal(groupsFrom({ v: 1, groups: many }).length, MAX_GROUPS);
    const big = g("big", Array.from({ length: MAX_MEMBERS + 20 }, (_, i) => `r:${i}`));
    assert.equal(groupsFrom({ v: 1, groups: [big] })[0].keys.length, MAX_MEMBERS);
});

test("a name is person-written text: whitespace collapsed, capped; a colour is one of the browser's nine, each with a CSS value", () => {
    assert.equal(cleanName("  a \n\t b  "), "a b");
    assert.equal(cleanName("x".repeat(GROUP_NAME_MAX + 9)).length, GROUP_NAME_MAX);
    assert.deepEqual([...GROUP_COLOR_NAMES].sort(), Object.keys(GROUP_COLOR).sort());
    assert.equal(newGroup([], { id: "n", name: "<b>x</b>", color: "nope" }, "r:1")[0].color, "grey");
    assert.equal(newGroup([], { id: "n", name: "<b>x</b>", color: "pink" }, "r:1")[0].name, "<b>x</b>");   // kept as TEXT; the list draws a text node
});

// --- joining, leaving, ordering, ungrouping, the empty group ---

test("joining puts the session at the place asked among the rows shown, and takes it out of its old group", () => {
    const groups = [g("a", ["r:1", "r:2", "r:3"]), g("b", ["r:9"])];
    assert.deepEqual(ids(joinGroup(groups, "a", "r:5", ["r:1", "r:2", "r:3"], 0)), ["a:r:5,r:1,r:2,r:3", "b:r:9"]);
    assert.deepEqual(ids(joinGroup(groups, "a", "r:5", ["r:1", "r:2", "r:3"], 2)), ["a:r:1,r:2,r:5,r:3", "b:r:9"]);
    assert.deepEqual(ids(joinGroup(groups, "a", "r:5", ["r:1", "r:2", "r:3"])), ["a:r:1,r:2,r:3,r:5", "b:r:9"]);
    assert.deepEqual(ids(joinGroup(groups, "a", "r:5", ["r:1", "r:2", "r:3"], 99)), ["a:r:1,r:2,r:3,r:5", "b:r:9"]);
    assert.deepEqual(ids(joinGroup(groups, "a", "r:5", ["r:1", "r:2", "r:3"], -4)), ["a:r:5,r:1,r:2,r:3", "b:r:9"]);
    // From another group: it leaves that one, and a group it empties is removed.
    assert.deepEqual(ids(joinGroup(groups, "a", "r:9", ["r:1", "r:2", "r:3"], 1)), ["a:r:1,r:9,r:2,r:3"]);
    // Already a member: it MOVES, never doubles.
    assert.deepEqual(ids(joinGroup(groups, "a", "r:3", ["r:1", "r:2", "r:3"], 0)), ["a:r:3,r:1,r:2", "b:r:9"]);
    // An unknown group changes nothing.
    assert.deepEqual(joinGroup(groups, "zz", "r:5", [], 0), groups);
});

test("a member the list is not showing keeps its slot when the shown ones are reordered or one joins", () => {
    // r:2 is not drawn (its runtime is offline, or it is pinned): the shown rows fill the other slots.
    const groups = [g("a", ["r:1", "r:2", "r:3"])];
    assert.deepEqual(ids(reorderGroup(groups, "a", ["r:3", "r:1"])), ["a:r:3,r:2,r:1"]);
    assert.deepEqual(ids(joinGroup(groups, "a", "r:7", ["r:1", "r:3"], 1)), ["a:r:1,r:2,r:7,r:3"]);
});

test("leaving and ungrouping: a session returns to its runtime, an emptied group goes, ungrouping keeps every session", () => {
    const groups = [g("a", ["r:1", "r:2"]), g("b", ["r:3"])];
    assert.deepEqual(ids(leaveGroup(groups, "r:1")), ["a:r:2", "b:r:3"]);
    assert.deepEqual(ids(leaveGroup(leaveGroup(groups, "r:1"), "r:2")), ["b:r:3"]);   // the empty group is removed
    assert.deepEqual(ids(leaveGroup(groups, "r:77")), ids(groups));                  // not a member: nothing
    assert.deepEqual(ids(ungroup(groups, "a")), ["b:r:3"]);
    assert.equal(groupOf(ungroup(groups, "a"), "r:1"), undefined);
    assert.deepEqual(ids(editGroup(groups, "a", { name: "  New  ", color: "red", folded: true })), ["a:r:1,r:2", "b:r:3"]);
    assert.deepEqual(editGroup(groups, "a", { name: "  New  ", color: "red", folded: true })[0], { id: "a", name: "New", color: "red", folded: true, keys: ["r:1", "r:2"] });
    assert.equal(editGroup(groups, "a", { color: "nope" })[0].color, "blue");
});

test("a new group draws after the others, holds only its first session, and is refused past the bound", () => {
    const groups = [g("a", ["r:1", "r:2"])];
    const out = newGroup(groups, { id: "n", name: "N", color: "red" }, "r:2");
    assert.deepEqual(ids(out), ["a:r:1", "n:r:2"]);
    assert.deepEqual(ids(newGroup(groups, { id: "a", name: "dup", color: "red" }, "r:9")), ids(groups));
    const full = Array.from({ length: MAX_GROUPS }, (_, i) => g(`g${i}`, [`r:${i}`]));
    assert.equal(newGroup(full, { id: "n", name: "N", color: "red" }, "r:99").length, MAX_GROUPS);
});

// --- keys, and a member that is gone ---

test("a key splits on its LAST colon", () => {
    assert.equal(runtimeOfKey("laptop:3f9a"), "laptop");
    assert.equal(runtimeOfKey("hub:abc:def01234"), "hub:abc");
});

test("a member whose session is deleted, archived, or whose runtime is unpaired or unreachable draws nothing and stays stored; a group of only such members draws no header", () => {
    const groups = [g("a", ["gone:1", "live:2", "arch:3"]), g("b", ["gone:4", "arch:5"])];
    // What the list holds: `live:2` only (a deleted or archived session is not in the index; an unpaired runtime has no row).
    const rows = [{ k: "live:2" }, { k: "other:9" }];
    const drawn = drawnGroups(groups, rows, (r) => r.k);
    assert.deepEqual(drawn.map((d) => [d.group.id, d.rows.map((r) => r.k)]), [["a", ["live:2"]]]);
    // Nothing was forgotten: a session that comes back (unarchived, the runtime re-paired, back online) is where it was.
    assert.deepEqual(groups[0].keys, ["gone:1", "live:2", "arch:3"]);
    const back = drawnGroups(groups, [...rows, { k: "arch:3" }, { k: "gone:1" }], (r) => r.k);
    assert.deepEqual(back[0].rows.map((r) => r.k), ["gone:1", "live:2", "arch:3"]);
    // Only a DELETE from this device forgets (`leaveGroup`, through `forgetInGroups`): the group is removed with its last member.
    assert.deepEqual(ids(leaveGroup(leaveGroup(groups, "gone:4"), "arch:5")), ["a:gone:1,live:2,arch:3"]);
});

// --- where a session is drawn: every combination ---

test("every combination of needs-you, pinned, grouped and recent has one home, in the order needs you > pinned > group > runtime", () => {
    const expected = {
        // needs, pinned, grouped, recent
        "1111": "needs", "1110": "needs", "1101": "needs", "1100": "needs", "1011": "needs", "1010": "needs", "1001": "needs", "1000": "needs",
        "0111": "pinned", "0110": "pinned", "0101": "pinned", "0100": "pinned",
        "0011": "group", "0010": "group",   // a grouped session stays in its group however old it is
        "0001": "runtime", "0000": "older",
    };
    let n = 0;
    for (let bits = 0; bits < 16; bits++) {
        const [needs, pinned, grouped, recent] = [8, 4, 2, 1].map((b) => !!(bits & b));
        const code = [needs, pinned, grouped, recent].map((x) => (x ? "1" : "0")).join("");
        assert.equal(homeOf({ needs, pinned, grouped, recent }), expected[code], code);
        n++;
    }
    assert.equal(n, 16);
});

test("grouped sessions leave their runtime's list without reordering what is left, and never count among its 'older'", () => {
    // Newest first, as the index lists them. Every session of runtime `r`; two are grouped, one of them old.
    const now = 100 * 86_400_000, day = 86_400_000;
    const sessions = [
        { k: "r:a", ts: now }, { k: "r:b", ts: now - day }, { k: "r:c", ts: now - 2 * day }, { k: "r:old1", ts: now - 40 * day }, { k: "r:old2", ts: now - 50 * day },
    ];
    const grouped = new Set(["r:b", "r:old1"]);
    const home = (s) => homeOf({ needs: false, pinned: false, grouped: grouped.has(s.k), recent: s.ts >= now - 30 * day });
    assert.deepEqual(sessions.filter((s) => home(s) === "runtime").map((s) => s.k), ["r:a", "r:c"]);
    assert.deepEqual(sessions.filter((s) => home(s) === "older").map((s) => s.k), ["r:old2"]);
    assert.deepEqual(sessions.filter((s) => home(s) === "group").map((s) => s.k), ["r:b", "r:old1"]);
});

test("a pinned and grouped session is drawn once, in Pinned, and its group remembers it", () => {
    const groups = [g("a", ["r:1", "r:2"])];
    const rows = [{ k: "r:1", pinned: true }, { k: "r:2", pinned: false }];
    const inGroup = rows.filter((r) => homeOf({ needs: false, pinned: r.pinned, grouped: !!groupOf(groups, r.k), recent: true }) === "group");
    assert.deepEqual(drawnGroups(groups, inGroup, (r) => r.k)[0].rows.map((r) => r.k), ["r:2"]);
    assert.deepEqual(groups[0].keys, ["r:1", "r:2"]);
    // Every member pinned or up in "Needs you": the group has nothing to draw.
    assert.deepEqual(drawnGroups(groups, [], (r) => r.k), []);
});

test("groups draw in the order they were made, and each in its own member order, across runtimes", () => {
    const groups = [g("b", ["lab:2", "laptop:1"]), g("a", ["laptop:3"])];
    const rows = [{ k: "laptop:1" }, { k: "lab:2" }, { k: "laptop:3" }];
    assert.deepEqual(drawnGroups(groups, rows, (r) => r.k).map((d) => [d.group.id, d.rows.map((r) => r.k)]), [["b", ["lab:2", "laptop:1"]], ["a", ["laptop:3"]]]);
});

// --- what a folded group says on its header ---

test("a folded group's header counts what is running or waiting and what is unread inside", () => {
    const rows = [{ s: "running", u: false }, { s: "waiting", u: false }, { s: "done", u: true }, { s: "done", u: false }, { s: "done", u: true }];
    const at = attentionOf(rows, { live: (r) => r.s === "running" || r.s === "waiting", unread: (r) => r.u });
    assert.deepEqual(at, { live: 2, unread: 2 });
    assert.deepEqual(attentionOf([{ s: "done", u: false }], { live: (r) => r.s === "running", unread: (r) => r.u }), { live: 0, unread: 0 });
});

// --- nothing of a group leaves this device ---

test("a backup collects none of it: the key is in no inventory entry, and a store holding it leaves it out", () => {
    for (const area of ["sync", "local"]) {
        assert.equal(classify(area, "view.sessionGroups"), null);
        assert.equal(classify(area, "wml-chat:view.sessionGroups"), null);
    }
    const stored = { "view.sessionGroups": groupsToStore([g("a", ["r:1"])]), "wml-chat:view.sessionGroups": groupsToStore([g("a", ["r:1"])]) };
    const out = collectSettings({ sync: { ...stored }, local: { ...stored } }, { encrypted: true });
    assert.equal(JSON.stringify(out.payload).includes("sessionGroups"), false);
    assert.equal(JSON.stringify(out.payload).includes("r:1"), false);
});

test("no code that talks to a runtime, a hub, another device, a backup, an export or a model names the groups' store", () => {
    const dirs = ["backup", "contract", "sw", "session", "hub", "pairing", "archive", "agent", "tools", "proto", "native", "sidebar/export", "ml"];
    const hits = [];
    const walk = (dir) => {
        for (const f of readdirSync(dir)) {
            const p = path.join(dir, f);
            if (statSync(p).isDirectory()) walk(p);
            else if (/\.(ts|tsx|mjs|js)$/.test(f) && /sessionGroups|session-groups/.test(readFileSync(p, "utf8"))) hits.push(path.relative(ROOT, p));
        }
    };
    for (const d of dirs) walk(path.join(ROOT, "src", d));
    for (const f of readdirSync(path.join(ROOT, "src"))) if (!/\.gen\./.test(f) && /^[^/]+\.(ts|tsx)$/.test(f) && /sessionGroups|session-groups/.test(readFileSync(path.join(ROOT, "src", f), "utf8"))) hits.push(`src/${f}`);
    // The session menu in the DevTools panel draws `SessionActions`, which imports the group rows only behind `withGroups`.
    assert.deepEqual(hits, []);
});

test("the groups' state is declared in the registry with audience `never`: no model, no inspector read", async () => {
    await import("../src/chat/view-mode.tsx");
    const { declaredState } = await import("../src/state-registry.ts");
    const d = declaredState().find((x) => x.id === "chat.sessionGroups");
    assert.ok(d, "declared");
    assert.equal(d.audience, "never");
    assert.equal(d.read, undefined);
    assert.equal(d.scope, "browser");
});

// --- the bounds, and groups that draw nothing ---

test("reading an over-bound value keeps the first 30 groups and 300 members in order, and writes nothing back", async () => {
    const many = Array.from({ length: MAX_GROUPS + 5 }, (_, i) => g(`g${i}`, Array.from({ length: i === 0 ? MAX_MEMBERS + 9 : 1 }, (_, j) => `r${i}:${j}`)));
    // Invalid entries do not use up the slots.
    const raw = { v: 1, groups: [null, { id: "bad" }, ...many] };
    const out = groupsFrom(raw);
    assert.deepEqual(out.map((x) => x.id), many.slice(0, MAX_GROUPS).map((x) => x.id));
    assert.deepEqual(out[0].keys, many[0].keys.slice(0, MAX_MEMBERS));
    const { installViewPrefs, sessionGroups } = await import("../src/chat/view-mode.tsx");
    const writes = [];
    installViewPrefs({ get: (k) => (k === "view.sessionGroups" ? raw : undefined), set: (k, v) => writes.push(k) });
    assert.equal(sessionGroups.value.length, MAX_GROUPS);
    assert.equal(writes.includes("view.sessionGroups"), false);
});

test("a full device refuses a 31st group and a full group a 301st member, with a sentence", async () => {
    const { groupsFull, groupFull } = await import("../src/chat/session-groups.ts");
    const full = Array.from({ length: MAX_GROUPS }, (_, i) => g(`g${i}`, [`r:${i}`]));
    assert.equal(groupsFull(full), true);
    assert.equal(groupsFull(full.slice(1)), false);
    assert.equal(newGroup(full, { id: "n", name: "N", color: "red" }, "z:1").length, MAX_GROUPS);
    const big = [g("b", Array.from({ length: MAX_MEMBERS }, (_, i) => `r:${i}`))];
    assert.equal(groupFull(big, "b", "z:1"), true);
    assert.equal(groupFull(big, "b", "r:3"), false);   // a member moving inside its own group is not a new member
    assert.deepEqual(joinGroup(big, "b", "z:1", [], 0), big);
    // With every member shown and the new one dropped at the top: an unguarded join would put z:1 first and cut r:299.
    assert.deepEqual(joinGroup(big, "b", "z:1", big[0].keys, 0), big);
    const { TOO_MANY_GROUPS, TOO_MANY_MEMBERS } = await import("../src/chat/session-groups-ui.tsx");
    assert.match(TOO_MANY_GROUPS, /at most 30 groups.*Manage groups/);
    assert.match(TOO_MANY_MEMBERS, /at most 300 sessions/);
});

test("30 ghost groups (no drawn member) fill the bound, and removing one frees a place", () => {
    const ghosts = Array.from({ length: MAX_GROUPS }, (_, i) => g(`g${i}`, [`gone:${i}`]));
    assert.deepEqual(drawnGroups(ghosts, [{ k: "live:1" }], (r) => r.k), []);   // nothing draws: no header to open a menu on
    assert.equal(newGroup(ghosts, { id: "n", name: "N", color: "red" }, "live:1").length, MAX_GROUPS);   // refused: the device is full
    const freed = ungroup(ghosts, "g7");                                           // "Manage groups…" > "Remove g7"
    assert.equal(freed.length, MAX_GROUPS - 1);
    assert.equal(newGroup(freed, { id: "n", name: "N", color: "red" }, "live:1").length, MAX_GROUPS);
});
