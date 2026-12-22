# Helper duplicates: base64-of-bytes and clipboard copy

Test file: notebooks/clones/confirm/helpers-b64.probe.mjs
Run: `node scripts/test-slot.mjs run -- node --import tsx --test notebooks/clones/confirm/helpers-b64.probe.mjs`
Summary lines: `tests 16, pass 15, fail 1`. The one failure is my own probe, not a src result: it logged `btoa(String.fromCharCode(...Uint16Array))`, and that throws InvalidCharacter for a code above 255. Every differential and stack-safety test passed.

## 1. Base64 of bytes

### Implementations (21 found; the 9 you named, plus 12 more)
Which bundle: esbuild bundles each entry's import graph, so "bundle" means who reaches the file (build.mjs ENTRIES).

| # | file:line | exported | algorithm | bundle |
|---|---|---|---|---|
| 1 | src/archive/db.ts:341 toBase64 | no | 0x8000 chunk spread + btoa | archive-worker, and Node tests |
| 2 | src/backup/backup-format.ts:137 b64 | no | same | background/offscreen/worker. The file header says it must run in Node and workers with only crypto.subtle and hash-wasm. |
| 3 | src/raster.ts:58 bytesToBase64 | no | same | page and background (workerRaster) |
| 4 | src/session/fs-serve.ts:21 toB64 | no | same | offscreen |
| 5 | src/sw/tab-favicons.ts:15 base64 | no | same | background |
| 6 | src/ml/ml-fs.ts:196 toB64 | no | hand-rolled alphabet, no btoa | isolated-world kit (gen-isolated-kit.mjs), plus fs-serve imports FS_READ_OPS from it |
| 7 | src/secret-fake.ts:256 toBase64 | no | same chunk spread | SW/offscreen |
| 8 | src/sw/sw-image-fetch.ts:41 toBase64 | no | 3*8192 chunks, per-byte fromCharCode, btoa per chunk, concatenated | background |
| 9 | src/pdf/pdf-wire.ts:27 bytesToB64 | YES | 0x8000 chunk spread | offscreen, sw-attach, attached-files, session-commands (already shared) |
| 10 | src/shell/sh-put.ts:137 base64Of | YES | same | background |
| 11 | src/sw/ml-wire-serve.ts:112 (inline) | no | same, but takes ArrayBuffer or any view | background |
| 12 | src/sw/sw-prices.ts:215 (inline) | no | same | background |
| 13 | src/session/image-worker.ts:53 (inline) | no | same | image-worker |
| 14 | src/chat/native-embed.tsx:114 base64Of (Blob, async) | no | same plus blob.arrayBuffer() | chat |
| 15 | src/hub/keys.ts:364 encodeChain (inline) | no | per-byte loop, btoa | hub |
| 16 | src/hub/keyring.ts:97 (inline) | no | `btoa(String.fromCharCode(...v))`, a single spread | hub |
| 17 | src/gallery/gallery-url.ts:24-28 encodeJson | no | base64url of UTF-8 JSON, a different job | gallery |
| 18 | src/secret-registry.ts:67 | no | btoa of a string to build search forms, not bytes to base64 | n/a |

NOT duplicates: src/sw/sw-shell-call.ts:665 `latin1` (it builds a string and does no base64). #17 and #18 do other jobs.
Inverse side, also duplicated: secret-fake.ts:255 fromBase64, ml-fs.ts:184 fromB64, pdf-wire.ts:34 b64ToBytes.
The index search (`node scripts/index.mjs 'base64|b64'`) finds the exported ones. pdf-wire's `bytesToB64` and `b64ToBytes` are the de facto shared helper: pdf-wire.ts has type-only imports, so any bundle can take it. A pdf-named file being the home for it is a misnomer.

### Differential results
The private functions are copied verbatim into the test, each with a file:line comment. #9 and #10 are imported for real.
Inputs: empty, 1, 2 and 3 bytes, all 256 values, random lengths 32767, 32768, 32769, 98311, 24576 and 24577, and 1 MiB.
Every one of #1-#11 and #15 matched `Buffer.from(b).toString("base64")` on every input (13 implementations x 12 inputs, all equal).
#12, #13 and #14 are the same body as #1 and were not run separately.

### Behavioural differences
- Stack safety: #16 (keyring.ts:97) overflows on a large input. `new Uint8Array(1<<20)` gives `RangeError: Maximum call stack size exceeded`, and it passes for 256 bytes. That is a latent bug. The same sentence in the other helpers' comments, "one spread overflows the stack", names the hazard. It looks like drift. The vault records it encodes are small, so it may never fire. #15 is safe (per-byte loop), just slow.
- Input types, probed with ArrayBuffer, number[], Buffer, and an offset view:
  - #1-#5, #7-#10 take a Uint8Array only. An ArrayBuffer gives silently wrong output (""), because `.length` is undefined, and a number[] throws TypeError (no `.subarray`).
  - #6 (ml-fs) also accepts a number[] (it only indexes).
  - #15 accepts number[], and throws TypeError on an ArrayBuffer.
  - #11 (ml-wire-serve) accepts everything, ArrayBuffer and any ArrayBufferView, by wrapping first. This is deliberate: its job is the wire encoding of arbitrary values.
  - The offset view and Buffer worked everywhere.
- #8 chunks per 3*8192 bytes and calls fromCharCode per byte (no spread). Its comment says the chunk is a multiple of 3 so padding stays out of the middle. Output is identical, a different style, and probably not slower in a meaningful way. Drift in style, not in behaviour.
- #6 (ml-fs.ts) is intentionally separate. Its comment at ml-fs.ts:179 says the alphabet is "Coded here rather than with `atob`/`btoa`: the world's globals are not this module's to rely on". It has no imports, runs in the isolated world kit, and "decides nothing" beyond shaping Node's API. This one must stay separate unless the shared module is also dependency-free and carries no btoa. A pure-JS shared encoder, with ml-fs's loop as the body, would serve every caller, though it would be slower than btoa for 1 MB.
- #2 (backup-format) is a standalone-reader module with its own header note ("nothing here touches chrome, window or storage"). A shared helper with no imports would still honour that, so there is no real blocker. `tools/wmlbak-decrypt.mjs` is a separate Node reader and is out of scope.

### Is there a bundle-boundary blocker?
No. esbuild inlines the import graph per entry. Workers (archive, image, pdf) and the isolated kit each bundle their own copy, and none forbids imports. The only constraint is "no dependencies, no `chrome`/`window`" (ml-fs's comment, backup-format's header, archive/db.ts's "pure over a sqlite Database"). A leaf file with no imports satisfies it.

### Recommendation
Create (or rename pdf-wire's pair into) a dependency-free leaf, for example src/bytes-b64.ts, exporting `bytesToBase64(bytes: Uint8Array): string` (0x8000-chunk loop and btoa, #9's body) and `base64ToBytes`. Callers to change: #1, #2, #3, #4, #5, #7, #8, #10, #12, #13, #14, #16, plus #11 and #15 (which can first normalise their input to a Uint8Array). The existing importers of pdf-wire's `bytesToB64` (offscreen, sw-attach, attached-files, session-commands) would move to it. Keep #6 (ml-fs) either as is, or switch it to the pure version if the leaf avoids btoa. Fix #16 as part of the move. Add the module's own differential test (this test file is the template).

## 2. Clipboard copy

### All uses in src/
| file:line | form | return | notes |
|---|---|---|---|
| src/sidebar/shell.ts:584 copyText + :590 execCopy | API, then textarea fallback | void (fire and forget) | content-script world of the host page; used once, at shell.ts:627 ("Copy run id") |
| src/sidebar/copy-hash.tsx:11 execCopy, :24 copyText, :31 useCopy | same order | Promise<void> | rejects when `execCommand` returns false or throws |
| src/sidebar/transcript/agent-detail.tsx:340-357 TokenChip | API, then textarea fallback, inline | void | |
| src/chat/platform.ts:86 | API only | Promise<boolean> | chat page, no fallback |
| render-panel.tsx:413 and :2004, archive-section.tsx:381, row-menu.tsx:99, mermaid-client.ts:149 | API only (`navigator.clipboard?.writeText`) | none | no fallback |

### Differences
- Return and failure reporting: shell's version returns void and swallows every failure (`catch { /* best-effort */ }`), and ignores `execCommand`'s boolean. copy-hash's version rejects when the copy fails, so `useCopy` shows "copied" only on success. agent-detail's fallback calls `ok()` after `execCommand` even when it returned false, so it can report "copied" for a failed copy.
- Fallback order: all three try the async API first and fall back to a textarea on a missing API or a rejection. They agree. shell.ts also wraps the API call in try/catch for a synchronous throw. agent-detail also catches a synchronous throw.
- Textarea details: shell's sits at -1000px/-1000px with no `focus()`. copy-hash's sits at 0,0 and calls `focus()` before `select()`. agent-detail's is `readonly` at position fixed, no focus. In an iframe, `focus()` can matter for `execCommand("copy")` to work. In the host page's document (shell.ts) the click's activation supplies the selection. I did not run a browser test, so this is by reading.
- Comments: shell.ts:581-583 says "Copy text to the clipboard from the content-script world ... falls back to a hidden textarea + execCommand("copy"), which works even when the page's Permissions-Policy blocks the API". It explains the fallback. It does not explain why it does not use copy-hash.tsx, and the code of the same shape appears in copy-hash.tsx:6-10 with the same Permissions-Policy reason. The duplication looks accidental (shell.ts predates the helper: its copy comes from the first HUD commit 743458f72), not deliberate.

### Could shell.ts import copy-hash's helper?
Not directly: copy-hash.tsx imports `preact/hooks` and `contract-run`, and shell.ts (the "sidebar-shell" entry, a core, unminified content-script bundle) imports no preact at all. Pulling copy-hash in would add preact/hooks to that bundle for a few lines of DOM code. There is no realm reason: both run in the page-side realm that has `document`/`navigator`. A split is needed: move `execCopy` and `copyText` (no preact) to a small leaf (for example src/sidebar/clipboard.ts), and keep `useCopy`/`Hash` in copy-hash.tsx re-exporting from it.

### Recommendation
Leaf src/sidebar/clipboard.ts with the copy-hash Promise-returning `copyText` (it is the strictest: it reports failure). Callers: shell.ts:584-597 (replace with `void copyText(hash).catch(() => {})`), agent-detail.tsx TokenChip (use `useCopy` or `copyText().then(ok)`, which also fixes the false "copied" on failure; it already imports `Hash` from copy-hash), render-panel.tsx:413 and the API-only call sites for consistency. chat/platform.ts:86 is the chat page's own platform seam (`Platform.copyText`), and `src/chat/` must not reach the extension's helper, so leave it. No bundle blocker.
