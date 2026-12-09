// session-waiting.tsx — what an opened session shows while nothing has arrived from its runtime: "Loading…", then that it is waiting, then that the runtime has not answered, with a way to ask again.

import type { Waiting } from "./chat-store";

/** The most characters of a runtime's name the waiting message shows: the name is the runtime's own text, so it is bounded here. */
export const WAIT_NAME_MAX = 48;

/** A runtime's name as the waiting message shows it: at most {@link WAIT_NAME_MAX} characters, cut with "…"; null when there is none to show. */
export function waitName(name: string | null | undefined): string | null {
    if (!name || !name.trim()) return null;
    const chars = [...name];
    return chars.length > WAIT_NAME_MAX ? `${chars.slice(0, WAIT_NAME_MAX).join("")}…` : name;
}

/**
 * What an opened session shows while its runtime has sent nothing (`ChatStore.waiting`): "Loading…" at first, then that it is
 * waiting for the runtime, then that the runtime has not answered, with Retry. Not an error: a busy runtime is not a fault.
 * The runtime's name is its own text: drawn as a text node in a `<bdi>`, so markup in it stays text and a bidi control in it
 * cannot reorder the words around it. With no name, a fixed phrase stands in.
 * @group chat
 * @gallery {"wait":"slow","name":"Work laptop","onRetry":"fn"}
 * @gallery {"wait":"silent","name":"Work laptop","onRetry":"fn"}
 * @gallery {"wait":"silent","onRetry":"fn"}
 */
export function SessionWaiting({ wait, name, onRetry }: { wait: Waiting | undefined; name?: string | null; onRetry: () => void }) {
    if (!wait) return <div class="empty">Loading…</div>;
    const n = waitName(name);
    const who = n ? <bdi class="chat-wait-name">{n}</bdi> : null;
    if (wait === "slow") {
        return (
            <div class="empty chat-wait" role="status">
                <div class="chat-wait-head">{who ? <>Waiting for {who}…</> : "Waiting for this session's runtime…"}</div>
                <div class="chat-wait-note">Nothing has arrived from it yet. This fills in as soon as it answers.</div>
            </div>
        );
    }
    return (
        <div class="empty chat-wait" role="status">
            <div class="chat-wait-head">{who ? <>{who} hasn't answered.</> : "This session's runtime hasn't answered."}</div>
            <button type="button" class="chat-earlier-retry chat-wait-retry" onClick={onRetry}>Retry</button>
        </div>
    );
}
