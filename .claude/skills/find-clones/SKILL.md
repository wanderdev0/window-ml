---
name: find-clones
description: Find duplicated code in window.ml — copies (renamed or not), copies that were pasted and then edited, and the same idea written twice in different code — ranked by what merging them would save. Use before a refactor that consolidates helpers, when you suspect a helper you need already exists in another shape, or when asked how much duplication the codebase carries.
---

# Finding duplicated code

Two tools, one per kind of duplication. Both read only git-tracked files.

## Copies: `scripts/find-clones.mjs` (two seconds, no network)

```bash
node scripts/find-clones.mjs                    # src/: top 40 groups + top 25 near-miss function pairs
node scripts/find-clones.mjs --files            # which files carry the most cloned tokens
node scripts/find-clones.mjs --tests            # src/ and tests/ (tests carry most of the repo's duplication)
node scripts/find-clones.mjs src/sidebar --min-tokens 30 --top 100
node scripts/find-clones.mjs --json             # for a script
```

Groups are syntactic units (a node, or a run of statements, members, JSX children, object properties or array
elements) whose tokens are equal once identifiers and literals are abstracted. The score is the tokens one extracted
helper would remove, discounted by its parameter count: `(n−1)·tokens·max(0, 1 − 4·params/tokens)`, so a shape
coincidence (`{a: x, b: y}` vs `{c: 1, d: "z"}`, many parameters) sinks and a real copy floats. `exact` means the
copies are textually identical apart from whitespace and comments. The near-miss list is MinHash/LSH over 7-token
shingles of whole functions (Jaccard ≥ 0.75): copies that were edited after pasting.

What it misses: an edited copy INSIDE a longer function (near-miss works on whole functions), and anything under
`--min-tokens` (50): the two identical `needsPerson`/`asks` predicates were found only by the embedding pass.

## The same idea written differently: `scripts/semantic-clones/` (minutes, needs the box)

```bash
set -a; . ./.env; set +a                               # OPENWEBUI_URL / OPENWEBUI_KEY
node scripts/semantic-clones/extract.mjs                # functions ≥40 tokens + their direct tests → tmp/semantic-clones/
python3 -I scripts/semantic-clones/embed.py             # qwen3-embedding:8b on the box's GPU; cached, a rerun embeds only edits
python3 -I scripts/semantic-clones/pairs.py             # mutual-5NN pairs, cos ≥ 0.8, tiered, filtered, joined with find-clones
python3 -I scripts/semantic-clones/judge.py --n2 80 --n3 120   # qwen3.6:35b verdicts, with test excerpts; resumable
```

All of `src/` (7,460 functions) embeds in about 7 minutes. Pairs are tiered by syntactic similarity (Jaccard of
5-token shingles): tier 1 (≥ 0.85) is find-clones' ground, tier 2 (0.3–0.85) is a copy that was edited, tier 3
(< 0.3) is the same idea written differently. Dropped before judging: a pair where one function calls the other
(`calls`) and same-named methods of classes implementing one interface (`interface`, e.g. the four `SessionHost`s).

**The judge's verdict is a ranking aid, never a finding.** It still calls wrappers, inverses and opposite operations
"overlap" at a real rate. Read the code (and the tests the pair carries) before claiming a duplicate, and before
merging two that DIFFER decide which behaviour is meant: a difference no test pins is either drift or an
undocumented decision, and only the code's owner can say which.

The run of 2026-12-06 and what it found: `notebooks/clones/` (the notebook reads pinned extracts; rerunning the
pipeline and `NB_REFRESH=1` refreshes them).
