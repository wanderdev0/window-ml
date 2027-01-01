// input-mark.ts — this frame's answer, by message, to the mark the worker sends after trusted input.

// The worker sends a mark to every document of ours in the tab once its keys or click are sent (sw/trusted-window.ts). It
// goes back on each route a decision takes from here, behind whatever that route already carries. This is the route by
// message; the shell's comes over the private port (parent-channel.ts) and a sessions port's over that port (made.ts
// `markedPort`). Imported by the extension's entry alone, before anything is mounted, so a frame that is never hosted
// answers too.

chrome.runtime.onMessage.addListener((m: { type?: unknown; id?: unknown } | undefined, sender) => {
    if (sender.id !== chrome.runtime.id || sender.tab) return;   // the service worker's word only
    if (m?.type !== "INPUT_MARK" || typeof m.id !== "string") return;
    void chrome.runtime.sendMessage({ type: "INPUT_BACK", id: m.id }).catch(() => { /* the worker is gone, and its window with it */ });
});

export {};
