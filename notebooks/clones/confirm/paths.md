# Path normalisation: `normal` vs `normalPath`

Verdict: CONFIRMED duplicate. The two bodies are semantically identical. Zero differences on 31 adversarial inputs and 200,000 fuzzed paths. No security difference.

## Implementations found
1. `normal`, src/shell/manifest-proposal.ts:73-77. Module-private. Split on "/", skip "" and ".", pop on "..", join with a leading "/".
2. `normalPath`, src/shell/sh-call.ts:68-75. Module-private. The same algorithm, written across more lines.
3. `normalRoot`, src/shell/stored-manifests.ts:73. A third sibling. It drops "" and "." but does NOT resolve "..". This is intended: it only compares roots "as the host resolved them", and the host's realpaths contain no "..".
4. `resolveFsPath` loop, src/ml/ml-fs.ts:147-150. The same split/skip/pop loop, but it is relative to `ML_FS_CWD` and then picks a root (a mount check for `ml.fs`). It is a related clone of the loop, not a drop-in.
5. Rejecters, not normalisers. They refuse "", "." and ".." segments outright: program-manifest.ts:858, manifest-proposal.ts:94 (`includes("..")`), session/files-list-serve.ts:54, session/ranged-reader.ts:106, sw-agent-files.ts:53, python/pkg-archive.ts:80. Another resolver is `worker-tools.ts:517-519` (`ml.table` under /files/, throws if the path climbs out). Different policy, not merged.

## What each feeds
- `normal` (manifest-proposal.ts):
  - line 132: `normal(p.path) !== normal(root/e.path)`. A host-resolved script path must equal the declared entrypoint under the root. A mismatch is refused with "outside root".
  - line 141: `facts.program.path.startsWith(normal(r) + "/")` picks the owning workspace.
  - line 165: `normal(x) === normal(r.root)` in `callsOfDraft`, for the evidence-run display filter.
  - This feeds a manifest PROPOSAL shown to a person, and it pins the manifest to a workspace. It is security-adjacent: the scope and root of a stored manifest.
- `normalPath` (sh-call.ts):
  - line 90/92 in `manifestFor`: it decides which script manifest applies to a call. A script-manifest match (`argv[1]` under a root) selects the manifest, so the call is treated as that reviewed script.
  - line 101: `rootsOf`.
  - line 118: a script-entrypoint check.
  - line 368 (`placeAmongRoots`): topLevel/isRoot flags that policies read.
  - lines 392 and 523-524: `inRoot` for the repo root fact.
  - This is the policy-matching and mount-ish side. It is security-relevant, since a wrong normalisation could select the wrong manifest or claim "in root".

## Difference table (input -> outputs)
`normal` vs `normalPath`: no input differs.
The inputs tried were "", "/", ".", "..", "a/../..", "/a/./b", "//a//b/", "a/b/../../../c", trailing slashes, "~", "~/x", "/~/x", backslashes ("a\\..\\b", "/a\\b/.."), "%2e%2e/", "/%2e%2e/x", unicode dots (U+2025, U+2024 pair, fullwidth U+FF0E, a zero-width space after ".."), NUL in the middle and at the end, "/a/.../b", "/a/..b/c", a 100k-segment path, "../" x10000, "/../../etc" and "/a/b/../../../../c". On all of them the outputs are equal. ".." at the root clamps in both ("/../../etc" -> "/etc").

Extra, `normalRoot` vs `normal` (the intended difference, and not a clone):
| input | normalRoot | normal |
| --- | --- | --- |
| `..` | `/..` | `/` |
| `a/../..` | `/a/../..` | `/` |
| `a/b/../../../c` | `/a/b/../../../c` | `/c` |
| `/../../etc` | `/../../etc` | `/etc` |
| `/a\0/../b` | `/a\0/../b` | `/b` |

## Intentional or drift
- `normal` and `normalPath` have no behavioural drift. Their doc comments differ trivially (`/a/c` vs `a/c` in the example), which is cosmetic. `normalPath`'s doc says "for an absolute path"; `normal` is the same.
- `normalRoot` is intentionally weaker (comment: "roots compare as the host resolved them"). Its input is a stored root and never a model- or script-controlled path. This is not a security hole as long as roots stay host-realpath. If a root ever arrived with "..", `normalRoot` would keep it literally, which fails closed in the `startsWith` check at stored-manifests.ts:108 (a mismatch means a refusal, not a pass). I did not verify the whole path there.
- Textual only. Symlinks are the host's job, and the doc comments say so on both.
- Existing tests: no test imports either function. They are module-private and never exported. Indirect pins:
  - tests/sh-call.test.mjs:423 pins `manifestFor` normalising `./scripts/../scripts/tool.mjs`.
  - tests/sh-call.test.mjs:134 and :283 use ".." operands in `shFacts`.
  - tests/manifest-proposal.test.mjs (the "pinned to what the host resolved" and callsOfDraft tests) covers `normal` only through `draftRequest`/`callsOfDraft`.
  - No test pins the clamping of ".." at the root, trailing slashes or NUL.
  - `test-cover.mjs src/shell/sh-call.ts` lists many unrelated suites. It is not narrowly useful.

## Security relevance
None found. Because the two are byte-for-byte equal in behaviour, no input passes one check and is stopped by the other. Residual note: a pair of module-private copies could drift later. Nothing today lets a path past a check.
Caveats: I did not audit the Rust host's own resolution. Both functions are textual by design.

## Recommended consolidation
Export one `normalizeAbsPath` (e.g. in a small shell path util, or `src/shell/sh-call.ts` if kept there) and import it into manifest-proposal.ts, replacing both copies. Keep `normalRoot` separate or fold it in. A shared function with `..` resolved would also be safe for it (roots from the host have no ".."), but this changes behaviour and needs a test. Consider reusing the same loop for `ml-fs.ts:resolveFsPath`. Optionally lift the splitting to take a base. Add a unit test pinning root clamping, "//a//b/" and NUL. Use `node scripts/move-symbols.mjs` per repo rules.

Test: notebooks/clones/confirm/paths.probe.mjs (bodies copied verbatim, with citations). It passes (2/2) via test-slot.
