// draft-marks.ts — WHICH SESSIONS HOLD SOMETHING NOT SENT, for the list's pencil marks (DRAFTS.md G1): the drafts
// store's keys as a hook, and the words a folded group's header says for them.

import { useEffect, useState } from "preact/hooks";
import { draftKeys, onDraftsChanged } from "../sidebar/drafts";

/** The keys that hold a draft (drafts.ts `draftKeys`), kept current: re-renders when a key gains or loses one. */
export function useDraftKeys(): ReadonlySet<string> {
    const [keys, setKeys] = useState(draftKeys);
    useEffect(() => { setKeys(draftKeys()); return onDraftsChanged(() => setKeys(draftKeys())); }, []);
    return keys;
}

/** What a folded group's header says for its drafts, beside "running" and "unread": "1 draft", "3 drafts", or nothing. */
export const draftsWord = (n: number): string => (n ? `${n} draft${n === 1 ? "" : "s"}` : "");
