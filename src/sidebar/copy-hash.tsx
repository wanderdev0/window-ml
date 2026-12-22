// copy-hash.tsx — click-to-copy: the `useCopy` hook and the short `Hash` chip, apart from ui-kit so a page with no panel
// (the bench's) renders the same chip.

import { useState } from "preact/hooks";
import { HASH_SHOWN } from "../contract/contract-run";
import { copyText } from "./clipboard";

// "copied!" feedback that reverts after a moment.
export function useCopy(): { copied: boolean; copy: (text: string) => void } {
    const [copied, setCopied] = useState(false);
    const copy = (text: string) =>
        copyText(text).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1200); }).catch(() => {});
    return { copied, copy };
}

/** A short hash rendered as click-to-copy, with a tooltip. `stop` swallows the
 *  click so copying a hash inside a session row doesn't also open the session.
 *  @group primitives, chips
 *  @gallery {"hash": "7b21d4e8"}
 */
export function Hash({ hash, stop }: { hash: string; stop?: boolean }) {
    const { copied, copy } = useCopy();
    // SHOWN short, COPIED whole — git's arrangement, and for git's reason: the identifier is long enough not to
    // collide over an archive's lifetime, and a name you might read out is short. What the click puts on the
    // clipboard is the real one, so a copied hash always resumes.
    const shown = hash.slice(0, HASH_SHOWN);
    return (
        <span class="tt">
            <code class="hash copyable" onClick={(e) => { if (stop) e.stopPropagation(); copy(hash); }}>{shown}</code>
            <span class="tt-pop" role="tooltip">{copied ? "copied!" : hash.length > shown.length ? `click to copy ${hash}` : "click to copy"}</span>
        </span>
    );
}
