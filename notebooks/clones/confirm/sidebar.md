# Sidebar clone confirmation

Tests: notebooks/clones/confirm/sidebar-needs-person.probe.mjs (Task A), notebooks/clones/confirm/sidebar-scroller.probe.mjs (Task B). Both copy the private function bodies verbatim, because card-state.ts imports `./pkg-shipped.gen`, which does not exist in this worktree (needs a build). Run via test-slot.

## Task A: "does this step need a person?"

### What each drives
- needsPerson, step-streak.tsx:176: keeps a step out of a folded streak (`streakable` :143, `foldableAll` :165). Decides folding only.
- asks, step-settle.ts:27: `noteSteps` :40 records `gated`. That sets `was.gated` and so how long a step stays "settling" (never group while running, GROUP_AFTER_MS after). Decides when a step may join a group.
- isPendingGate (+pendingAskOf), card-state.ts:145-152: drives the approval card. `hasPendingGate`, `runIsPending`, hud-card.tsx:238 `pendingStep` and :241 `pendingAsk`.

### Result
needsPerson and asks are byte-identical bodies (confirmed; the test asserts equal on every state). They are a true duplicate.

isPendingGate differs. Output of a.test.mjs (AgentStep states, run "r1", seq 1):

| state | needsPerson | asks | isPendingGate |
|---|---|---|---|
| own gate waiting (pending+awaitingApproval) | true | true | true |
| own gate, already decided on this surface (decidedSteps has stepKey) | true | true | false |
| nested ask pending | true | true | true |
| nested ask pending, already answered here (decidedSteps has askKey) | true | true | false |
| nested ask external | true | true | false |
| nested ask with id failing ASK_ID | true | true | false |
| nested ask on a step with pending:false | true | true | false |
| awaitingApproval but pending:false | false | false | false |
| plain running | false | false | false |

So the card and the transcript do disagree about the same step, in five states.

### What a person sees
- Decided here (rows 2 and 4): the card disappears at once (optimistic, via `decidedSteps`). The transcript keeps the step unfolded and unsettled until the worker's event clears `awaitingApproval` or the ask state. This is a short window, and the only visible effect is that the step does not fold in that beat. Intended: step-streak.tsx:170-174 says "A decision is never hidden, so it stays out until it is answered", and the step-settle comment says "the beats around it". In the other direction the card must not ask twice, hence `decidedSteps`. Intended divergence.
- External ask (row 5): no card here, since it is answered elsewhere. The transcript keeps the step open. Defensible (the person is needed, just not on this surface). Not a bug, but nothing documents it.
- Bad id (row 6): ASK_ID guard exists so the card never sends an unanswerable id. The transcript still holds the step open, which is harmless.
- Ask on a non-pending step (row 7): needsPerson is true and nothing offers a card. Possible stale-state quirk: a finished step with a leftover pending ask stays unfolded forever. I could not find code that produces this state; unverified, low risk.

### Fourth and fifth predicates (same meaning, a variant)
- agent-detail.tsx:465: `askWaiting = !!st.pending && !!st.asks?.some(a => a.state==="pending" && !a.external)`. It needs `pending` and excludes external, so it is a third mix of the same rule. Drives `holdsForAsk`/`forcedOpen` for a code step.
- ask-card.tsx:94 `isWaiting` (per ask, with decidedSteps). Drives which ask cards are drawn.
- agent-detail has `awaiting` for the own gate (not inspected in depth).
- export-json.ts:35 maps pending asks for export (different purpose).
No other `awaitingApproval && pending` in src/sidebar outside the three.

### Intentional vs drift
- needsPerson vs asks: pure drift (copy). A comment in step-settle even says the same thing in other words. Merge.
- isPendingGate: intentional difference, not mergeable as is.
- Drift risk: needsPerson/asks and agent-detail:465 disagree already (pending, external). In an external-ask-on-a-non-pending step, the streak holds and detail does not force open.

### Tests pinning behaviour
- tests/step-streak.test.mjs:52 (own gate holds a streak) and :235-237 (nested ask holds a streak).
- tests/step-settle.test.mjs:17-30 (gated step settles later). No test for the card vs transcript disagreement, nor for isPendingGate/pendingAskOf (grep: none in tests/*.mjs).
- test-cover for step-streak.tsx printed an unrelated broad list (not informative).

### Recommended consolidation
Export one `stepNeedsPerson(st)` from a leaf (e.g. alongside the StepAsk type, or step-settle.ts), used by step-streak and step-settle. Define isPendingGate in terms of the same pieces (`ownGateWaiting(st)`, `pendingAsks(st)`) with the surface-only filters (decided, external, ASK_ID) kept as explicit parameters. Decide deliberately whether agent-detail:465 should use it. Add one table test like a.test.mjs pinning the disagreements as intended.

## Task B: scroll parent finder

### Implementations
- scrollerY (render-panel.tsx:1189): `scrollHeight <= clientHeight + 1` skipped (needs >=2px overflow); guards `typeof getComputedStyle`; accepts auto|scroll; fallback `document.scrollingElement`.
- scrollerOf (transcript-window.tsx:79): `scrollHeight > clientHeight` (1px counts); accepts auto|scroll; fallback null; takes `Element|null`.
- Also scrollerX render-panel.tsx:1059 (horizontal, has its own tests output-cell.test.mjs:633-700, one-pixel overflow is not a scroller, accepts `hidden`). No other vertical finder in src/sidebar or src/chat (grep for scrollingElement/overflowY: only these; tools.ts:746 is page-side, unrelated).

### Callers
- scrollerY: `useCodeFind` only (:1204; used at :781 and :1711). The fallback matters: the code block's match reveal then scrolls the document, with viewport maths (`window.innerHeight`) when `sy === document.scrollingElement`.
- scrollerOf: `holdPosition` (:93, restores scrollTop after items are drawn above) and `EarlierInThread` IntersectionObserver root (:185). A null result is correct for the observer (null root = viewport) and means "no-op" for holdPosition.

### Disagreements (b.test.mjs, verbatim copies)
| case | scrollerY | scrollerOf |
|---|---|---|
| scrolling ancestor | S | S |
| no scrolling ancestor | document | null |
| 1px overflow (scrollHeight = client+1) | document | S |
| 2px overflow | S | S |
| overflow hidden / overlay with overflow | document | null |
| nested, outer scrolls | OUT | OUT |

### What a person sees
Nothing demonstrable. The 1px tolerance only differs on sub-pixel rounding. The fallback difference is purposeful: the find reveal needs somewhere to scroll, the observer and hold need "no scroller, nothing to do / viewport". If the transcript were scrolled by the document (not an inner element), holdPosition would do nothing there while a code find would scroll the document; I could not confirm which surface scrolls the document (not checked in a browser). No jump-to that does nothing was found.

### Duplicated headroom logic (render-panel.tsx ~352-359 table find, ~1202-1212 code find)
Both: if `hit.top < top + 40 || hit.bottom > top + h - 8` then `scrollTop += (hit.top - top) - h/3`, then `revealSideways`. Differences: the table's scroller is fixed (`:scope > .r-df-scroll`, its box from getBoundingClientRect), no document/viewport case; the code find resolves the scroller dynamically and handles the document scroller (top 0, height innerHeight). Same constants 40, 8, 1/3, same semantics. Genuine duplicate of about 3 lines. The code version is a superset.

### Tests
- holdPosition: tests/transcript-window.test.mjs:126 (stub scroller, delta restore). No test of scrollerOf's null fallback or of the IntersectionObserver root.
- scrollerY / useCodeFind reveal: no unit test; output-cell.test.mjs:289 covers open/close of the find bar only. scrollerX is pinned (:633-700). The reveal headroom is unpinned.

### Recommendation
Factor `scrollerY(from, {fallback})` or one `scrollParent(el, {minOverflow, fallbackToDocument})` in a small DOM helper (source of scrollerX could join with an axis arg). Factor `revealInScroller(sc, hit, {top,height})` for the 40/8/third rule used by both finds. Add tests for both before moving (the 1px case, the null/document fallback, the headroom thresholds). Low value: both divergences are explainable, so treat the scroller finders as a mild clone, and the headroom block as the real duplicate.
