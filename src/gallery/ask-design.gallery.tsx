// ask-design.gallery.tsx — the gallery's entry for a fetch's approval card, a running step's and a detached cell's, with its time left set from now.

import { render } from "preact";
import { AskList } from "../sidebar/transcript/ask-card";
import { TaskAskDeck } from "../sidebar/transcript/task-ask-deck";
import { JsonFacts, type JsonForm } from "../sidebar/transcript/ask-json";
import type { GalleryEntry } from "./gallery-entry";

/** A plain GET as the worker sends it. */
const FACTS = { kind: "fetch", url: "https://example.com/a?b=c", host: "example.com", method: "GET", credentials: false, rendered: false, interactive: false, effects: [{ op: "read", res: { kind: "net", host: "example.com" } }] };

/** A call whose facts stay in sight: another method, headers with a zero-width space, a write. */
const POST = { method: "POST", headers: { "x-team": "a\u200bb" }, effects: [{ op: "write", res: { kind: "net", host: "example.com" } }] };

/** What a variant sets: which card, the seconds left of a five minute wait, facts laid over the plain ones, and how an object among them is drawn. */
interface Props { card: "step" | "cell"; left?: number; facts?: Record<string, unknown>; json?: JsonForm }

let draws = 0;   // state: plumbing — numbers each draw of the gallery entry

/** Draw one card. Each draw has a run id of its own, so no hold or clock carries over between variants. */
function draw(el: HTMLElement, p: Props): void {
    const n = ++draws, hash = `ask-design-${n}`, now = Date.now(), expiresAt = now + (p.left ?? 290) * 1000;
    const id = `a${String(n).padStart(24, "0")}`;
    const ask = { id, kind: "fetch", state: "pending", raisedAt: expiresAt - 300_000, facts: { ...FACTS, ...p.facts } };
    render(<JsonFacts.Provider value={p.json ?? "fit"}>{p.card === "cell"
        ? <TaskAskDeck key={n} hash={hash} live asks={[{ ...ask, state: "pending", expiresAt, task: { id: "t1", step: 3, localStep: 2, seq: 7, detachedAt: now - 60_000 } }]} />
        : <AskList key={n} hash={hash} live st={{ step: 3, seq: 3, tool: "exec", pending: true, asks: [ask] } as never} />}</JsonFacts.Provider>, el);
}

/** The gallery's fetch approval card, in each state its design is looked at. */
export const gallery: GalleryEntry[] = [{
    id: "fetch-ask-card",
    title: "A fetch's approval card",
    summary: "A running step's fetch ask and a detached cell's, with the time left",
    groups: ["approval"],
    props: { card: "step" },
    variants: {
        "running step": { card: "step" },
        "detached cell": { card: "cell" },
        "detached cell, last minute": { card: "cell", left: 42 },
        "facts in sight": { card: "step", facts: POST },
        "facts in sight, always a tree": { card: "step", facts: POST, json: "tree" },
        "a small list, always a tree": { card: "step", json: "tree" },
        "too large for one line": { card: "step", facts: { method: "POST", body: { query: "select region, sum(total) from orders group by region", limit: 100, dryRun: false } } },
    },
    mount(el, props) {
        draw(el as HTMLElement, props as unknown as Props);
        return { update: (p) => draw(el as HTMLElement, p as unknown as Props), destroy: () => render(null, el as HTMLElement) };
    },
}];
