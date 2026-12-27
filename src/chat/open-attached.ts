// open-attached.ts — a press on a sent file's chip: ask the runtime for the file under `attached/<id>`, and open the file viewer on it.

// Nothing is asked while a transcript is drawn. The file is found by its id alone, the name of its handle folder, never
// by its name, and its path is joined as the files panel joins a row's.

import type { SessionKey } from "../session/session-host";
import { view } from "../sidebar/store";
import type { ChatStore } from "./chat-store";
import { filePreviewOpen, goneAfterListing, GONE_SENTENCE, openFilePreview, previewListing } from "./file-preview";
import { canPreview, join, rowLabel } from "./files-rows";

/** The press being answered, or null: a later press, or leaving its session, ends it. */
let pending: { asked: string } | null = null;   // state: plumbing (one press in flight)

/**
 * Open one attached file of a session. A second press while the first is asked asks nothing; an answer for a session the
 * person has left, for a press a later one replaced, or with another file opened meanwhile, opens and says nothing.
 * @param store the page's store
 * @param key the session
 * @param id the file's id
 * @param from the control pressed, focused again when the viewer closes
 */
export async function openAttached(store: ChatStore, key: SessionKey, id: string, from: HTMLElement): Promise<void> {
    const asked = `${key}\u0000${id}`;
    if (pending?.asked === asked) return;
    const mine = pending = { asked };
    const before = filePreviewOpen.peek();
    const off = view.subscribe((v) => { if (pending === mine && !(v.name === "detail" && v.hash === key)) pending = null; });
    const dir = `attached/${id}`;
    try {
        const r = await store.listFiles(key, dir);
        if (pending !== mine || !from.isConnected || filePreviewOpen.peek() !== before) return;
        if (!r.ok) {
            if (r.error.code === "not-found") store.notify(GONE_SENTENCE.gone);
            else store.notifyFailure(r.error);
            return;
        }
        const [only, more] = r.data.entries;
        const entry = !more && !r.data.next && only?.kind === "file" ? only : undefined;
        const why = goneAfterListing(entry);
        if (why) store.notify(GONE_SENTENCE[why]);
        else if (entry && canPreview(entry, false)) {
            openFilePreview(key, join(dir, entry.name), rowLabel(entry), undefined, from);
            // this listing is what the viewer's `⋮` is decided from; `attached/<id>` are names the runtime made, stored as shown
            previewListing.value = { key, dirs: new Map([[dir, { entries: r.data.entries, loading: false, stored: dir, detail: r.data.detail === true }]]) };
        }
    } finally {
        off();
        if (pending === mine) pending = null;
    }
}
