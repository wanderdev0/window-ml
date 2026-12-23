// clipboard.ts — copy text to the clipboard from any surface: the async API, then a textarea and execCommand; rejects when neither copied.
//
// No imports, so the content-script shell (no preact) and the sidebar app share the one copy.

/**
 * Copy with a hidden textarea and `execCommand("copy")`, rejecting when the browser says nothing was copied.
 * It is the fallback for a page where the async Clipboard API is absent (http) or withheld: a host page's
 * Permissions-Policy can block `clipboard-write` in our iframe even though the API exists.
 */
export function execCopy(text: string): Promise<void> {
    return new Promise((resolve, reject) => {
        try {
            const ta = document.createElement("textarea");
            ta.value = text; ta.style.cssText = "position:fixed;top:0;left:0;opacity:0";
            document.body.appendChild(ta); ta.focus(); ta.select();
            const ok = document.execCommand("copy"); ta.remove();
            ok ? resolve() : reject(new Error("execCommand copy failed"));
        } catch (e) { reject(e); }
    });
}

/** Copy to the clipboard, tolerantly: the async API first, then `execCopy` when the API is absent, throws or rejects; the promise rejects only when both failed. */
export function copyText(text: string): Promise<void> {
    try {
        if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text).catch(() => execCopy(text));
    } catch { /* fall through to the textarea */ }
    return execCopy(text);
}
