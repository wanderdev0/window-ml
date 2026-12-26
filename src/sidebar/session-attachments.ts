// session-attachments.ts — which attached files a session holds and which were deleted, as a client keeps them: the one rule for a root `files.list` answer, and the panel's, overlay's and HUD card's ask over this browser's sessions port (docs/spec/FILE_MANAGE.md, "A deleted attachment that history still shows").

import { signal } from "@preact/signals";
import { LocalHost } from "../chat/local-host";
import type { CommandResult, SessionAttachments } from "../session/session-host";
import type { PortLike } from "../session/session-server";
import { bareHash } from "./services";
import { THIS_BROWSER_RUNTIME } from "./task-feed-client";

/**
 * The lists held after a root `files.list` answer. An answer without them clears what was held (the runtime withheld
 * them), as a refusal of the session does; any other failure keeps it.
 * @param held the lists held, by session key
 * @param key the session asked about
 * @param r the root's answer
 * @returns `held` itself when nothing changes
 */
export function takeAttachments(held: ReadonlyMap<string, SessionAttachments>, key: string, r: CommandResult<"files.list">): ReadonlyMap<string, SessionAttachments> {
    const got = r.ok ? r.data.attachments : undefined;
    const clears = r.ok || r.error.code === "unsupported" || r.error.code === "not-found" || r.error.code === "forbidden";
    if (!got && !(clears && held.has(key))) return held;
    const next = new Map(held);
    if (got) next.set(key, got); else next.delete(key);
    return next;
}

/**
 * The attachments members of the services seam for a frame with no `ChatStore`: a session is asked about when its first
 * view that shows a file is mounted, over a port opened for that one command and closed after it. No `files-changed`
 * reaches these frames, so it is asked again only when such a view is opened again.
 * @param connect opens a port to this browser's session server
 */
export function attachmentsOverPort(connect: () => PortLike): { sessionAttachments(session: string): SessionAttachments | undefined; watchAttachments(session: string): () => void } {
    const known = signal<ReadonlyMap<string, SessionAttachments>>(new Map());   // state: cache
    const watching = new Map<string, number>();   // state: plumbing — how many mounted views show each session's files
    const asking = new Set<string>();   // state: plumbing — the asks in flight
    const ask = async (hash: string): Promise<void> => {
        if (asking.has(hash)) return;
        asking.add(hash);
        const host = new LocalHost(connect);
        try {
            const r = await host.send({ type: "files.list", session: { runtime: THIS_BROWSER_RUNTIME, hash }, path: "", limit: 1 });
            known.value = takeAttachments(known.peek(), hash, r);
        } finally {
            host.dispose();
            asking.delete(hash);
        }
    };
    return {
        sessionAttachments: (session) => known.value.get(bareHash(session)),
        watchAttachments: (session) => {
            const hash = bareHash(session);
            const n = watching.get(hash) ?? 0;
            watching.set(hash, n + 1);
            if (!n) void ask(hash);
            return () => {
                const left = (watching.get(hash) ?? 1) - 1;
                if (left) watching.set(hash, left); else watching.delete(hash);
            };
        },
    };
}
