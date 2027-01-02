# Policies

A policy is a short script in the read-only dialect's policy realm that looks at one gated call's resolved facts and
answers allow, deny, ask, or nothing. The store (`sw-policies.ts`) keeps them by scope and judges a call against them; a
consumer asks it before it asks the person. This file is how that is built and where it can go wrong. What a policy
is FOR, and the design around it: [`../spec/POLICIES.md`](../spec/POLICIES.md). The effect algebra behind the built-in
default: [`../spec/EFFECTS.md`](../spec/EFFECTS.md). The language a policy is written in, and why it cannot do harm:
[the policy realm](readonly-exec.md#the-policy-realm).

## Where things live

| What | Where |
| --- | --- |
| The store, `judgeCall`, `rememberFetchUrls`, `withPolicies`, `forgetRunPolicies` | `src/sw/sw-policies.ts` |
| The evaluator (`evalPolicy`) | `src/readonly-exec/`, exported through `src/readonly-exec.ts` |
| The built-in default (`free`, `boundFor`, `fromFetch`) | `src/effects.ts` |
| The first consumer's gate: policy consulted first, `reused` on the call's row | `autoApprove` in `src/agent/agent-host.ts` |
| That gate's inputs (`fetchPolicy`), the run log records, "Approve + remember" | `src/sw/sw-run-host.ts` |
| The fetch's own choke point, which judges again | `consented` in `runMl`, `src/sw/worker-tools.ts` |
| A call a policy refused (`refused` on the `autoApprove` result) | `src/agent/agent-loop.ts` |
| Deleting a session removes its policies | `forgetRun` in `src/background.ts`; `onEvicted` in `src/sw/sw-sessions.ts` |
| `kept` on the resume note | `runPolicyLabels` in `src/sw/sw-sessions.ts`, `src/session/session-commands.ts` |
| What the model reads | `policies` on `CurrentSnapshot` (`src/agent/current-context.ts`) |
| A proposal from the model: its check, its measured breadth, the card's note | `src/sw/policy-proposal.ts` |
| The `propose_policy` tool (reports the decision; adds nothing) | `src/tools/propose-policy-tool.ts` |
| Several rules in one proposal (`rules`, `checkProposals`, `PROPOSAL_ROWS_MAX`): one card with a note per rule (the descriptor's `rules`, drawn as a deck where every rule has a `card`, else as a section per rule; `text` and `note` stay the whole proposal and carry the `// Rule i of n: <effect>` and `Rule i of n.` markers the red team's pin reads), one answer adds all, each its own run policy sharing `StoredPolicy.proposal` | `src/sw/policy-proposal.ts`, `src/sw/sw-run-host.ts` |
| Its gate: precheck, card, the add in the resolve (`offersProposals`) | `src/sw/sw-run-host.ts` |
| The `act` consumer (a click or a type): `actFacts`, the recorded acts a proposal's breadth is measured over (`noteAct`), `actElement` (the page's resolution of the element) | `src/sw/sw-policies.ts`, `src/tools/builtin-tools.ts` |
| Its gate: `actPolicy` asks the page for the element, judges, and the self-approval list is the builtin `allow`; `autoApprove` is async for this | `src/sw/sw-run-host.ts`, `src/agent/agent-host.ts`, `src/agent/agent-loop.ts` |
| The `page` consumer's card (a call to a tool a page offered; unwired until the routes slice): the builder from the run's stored origin, the rows both the sidebar and the phone draw, the phone's cut-down copy, and the source "Make a policy from this" writes | `src/sw/page-ask.ts`, `src/page-ask.ts`, `src/page-rule-source.ts`, `src/sidebar/transcript/page-ask-card.tsx` |
| The acceptance test: four rules, two origins, the demo site's server-side log | `tests/e2e/policy-worked-example.spec.mjs`, `tests/e2e/fixtures/demo-site/server.mjs` |
| Every policy source written anywhere, for measuring a grammar or a lifter over ("The policy corpus" below) | `tests/fixtures/policy-corpus.json` |
| The lifter: a source that fits the tree's fragment, as a tree ("The lifter" below) | `src/readonly-exec/policy-lift.ts` |

State is declared in the registry as `policies.global` and `policies.run` (audience `model`, exposed as
`ml.current.policies`). Both keep a policy as `StoredPolicy`: `id`, `scope`, `consumer` (`"fetch"`, `"sh"` for `ml.sh`, whose facts its own consumer builds, `"act"`, and `"setting"` for `change_setting`),
`effect`, `source`, `label`, `origin` (`person`, `card`, or `proposed` for one the model proposed and the person approved) and `created`.

## Scopes and lifetime

| Scope | Whose | Stored in |
| --- | --- | --- |
| `global` | the person, for every run | `chrome.storage.local`, key `ml_policies_global` |
| `run` | one session, by its hash | `chrome.storage.local`, key `ml_policies_run` (an object keyed by hash) |

Both are `local`, never `sync`. A policy about this browser's backend and the sites it reaches has no business following
the person to another machine, and a `sync` quota (8 KB per item) would cap the list the first time a run remembers a few
dozen URLs.

A run policy is keyed by the session hash, so it survives a resume: the resumed session has the same hash. The resume
note (`session-resumed`) lists the labels in `kept`, for the person reading the divider and the exports. The note is
not shown to the model; the model reads the policies themselves in `ml.current.policies`.

A run's policies go when its session does, deleted or archived (the scope table in
[`POLICIES.md`](../spec/POLICIES.md), "Scopes"): `forgetStored` calls `forgetRun`, which calls `forgetRunPolicies`, and
`onEvicted` does the same for an eviction whose outcome is `"deleted"` or `"archived"`. An archived session that comes
back starts with none; an eviction whose move to the archive failed (`"kept"`) keeps them.

A fork the WORKER builds inherits a run's policies and a fork a PAGE builds inherits nothing (`POLICIES.md`, "Scopes"):
today's fork is page-side and reaches the worker as a plain start it cannot tell from a new run, and a page naming a
parent hash to inherit its grants would be an escalation route. No worker-built fork exists yet, so nothing inherits.

The run scope is capped at 500 sessions (`RUN_POLICY_SESSIONS_MAX`). Past it, `saveRuns` drops the session whose
policies were written longest ago; `addRunPolicy` re-inserts the session last, so the one being written is never the one
dropped.

## How a call is judged

`judgeCall(runId, consumer, facts, placement)`:

1. Before the saved policies are read after a worker wake, return `"ask"` and do nothing else (see Traps).
   Otherwise collect the global policies and the run's, and keep those of the call's `consumer`.
2. Evaluate each with `evalPolicy(source, facts, effect)`. A policy that breaks (does not parse, falls out of the
   dialect, throws, returns something that is not a boolean) is recorded: `brokenReason(id)` for the
   policy page, and the caller writes a `policy`/`broken` run log record with the policy id. A broken `allow` is NO
   OPINION; a broken `deny` or `ask` makes the call ASK (ruling 108, "A broken deny or ask asks" below). An `allow` that held
   after reading a fact that is `null` is no opinion too, with `unknown` naming the fact, and is not broken (see
   "A null fact is unknown" below).
3. A `deny` that evaluates cleanly, from any policy, in either scope, returns at once. Deny wins across scopes; the
   loop goes on past a broken policy, so a clean `deny` after it still wins.
4. Otherwise the first `ask` returns `decision: "ask"` with the policy in `by`, ahead of any `allow` and of the built-in
   default ("The `ask` answer" below). Otherwise the first `allow` returns, with the policy that gave it in `by`.
   Over a call that sends the person's credential, only an `allow` whose evaluation read `c.credential` counts
   (`evalPolicy`'s `readCredential`, set by the evaluator on a read by name off the root facade), wherever it stands in
   the list, and only when the call says what it acts on (`credentialScopeKnown`); the built-in default never answers
   one. The rule: `docs/spec/POLICIES.md`, "A call that sends the person's credential".
5. With no answer from the person, the built-in default applies: `free(facts.effects, boundFor(placement))` from
   `src/effects.ts` allows the call when its effects are inside what the placement bounds, and `by` is `"builtin"`.
   That never allows a network fetch, so for `fetch_url` the default is always "nothing".
6. Otherwise `decision` is `undefined` and the tiers above the store (the free tiers, then a card) decide.

A caller that wants only the PERSON's answer ignores `by === "builtin"`; both callers of the fetch consumer do.

`fetchFacts(url, { credentials, rendered, interactive })` builds the facts a `fetch` policy sees: `kind: "fetch"`,
`url`, `host` (lowercased hostname), `method: "GET"`, `credentials`, `rendered`, `interactive`, and `effects`. Add a
consumer by widening `PolicyConsumer` and `validList`, and give it a facts builder.

`navigateFacts(url)` is the same read in its interactive mode (`credentials`, `rendered` and `interactive` all true):
`POLICIES.md`, "Navigate is a fetch". Three callers judge it, each the `fetch` consumer:

- `navigate` itself (`autoApprove`, `agent-host.ts`, through the run host's `navPolicy`): `deny` refuses it, `ask` or a
  store not read yet carries it to a card, `allow` skips the cross-origin card. An `allow` with no card adds the origin
  to the turn's `consentedOrigins` only, never to the run's as-you grants (`grantRunOrigin`, `worker-tools.ts`): only a
  person on a card grants an origin as-you (the 2026-10-24 correction).
- A run built without `crossOrigin` (a page's own `ml.agent`) has a `navigate` tool that refuses a cross-origin URL. The
  person's word lifts that for ONE call: when this navigate's `navigateFacts` is allowed by a policy of origin `proposed` or
  `person` (never another consumer's `allow`; a builtin is refused too, as defence in depth, since `by` is already empty for a
  navigate nothing decides), `sendTool` (`sw-run-host.ts`) marks the message
  `crossOriginWord` at the send, and the page's `runDelegatedTool` runs that call with a `crossOrigin: true` tool. It is
  a field of the message, never of the tool's arguments, so a model cannot say it. A `deny` or `ask` still wins in
  `autoApprove`, and the arrival is still judged.
- Every page the run's tab COMMITS while the run is live (`nav-arrival.ts`, from `webNavigation.onCommitted`), whoever
  caused it. `arrivalVerdict` turns the judgement into a hold, a consent, or a pass; a builtin answer and no answer both
  pass and consent nothing. An `ask` asks about every arrival it covers, an origin already consented included.
- A `click` whose element sits in a link (`clickHref`, `builtin-tools.ts`, returned by the click's precheck): a `deny`
  refuses the click before it is made. The page answers the precheck, so this layer saves a page load and nothing more;
  the arrival check does not rely on it.

`propose_policy` names `interactive` among the facts, and `measureBreadth` (`policy-proposal.ts`) judges each URL it
measures as a navigation too: the card says when a proposal would also let the run go to those pages, ask first, or
stop it.

## A null fact is unknown

`null` on a fact means the host could not tell (`SHELL.md`, the optional-fact rule). An `allow` whose evaluation read
one never fires; a `deny` that read one does, which is the narrow direction (`POLICIES.md`, the tree's ruling of
2026-10-21). It is the deciding layer's rule, so a writer cannot forget it: `!c.repoConfigRunsCode`, `!== true` and
`=== null` all ask where the fact is `null`. Two answers in the 2026-10-21 interviews allowed `git status` there.

How the realm knows (`nullRead` on the `Evaluator`, read by `evalPolicy`):

- A member read of a strict facade's field whose value is `null` (`strictRead`), which covers aliases, destructuring,
  object spread and optional chaining, since all of them read through it.
- A `null` field inside a value handed to a builtin or a constructor (`noteNulls`: `JSON.stringify(c)`,
  `Object.values(c.program)`, `new Map(Object.entries(c))`), walking through what the script built to the facades in it.
  `Object.keys` and `getOwnPropertyNames` read names, not values, and are exempt.
- A list in the facts that holds a `null` element marks the whole evaluation when the facade is built: an element leaves
  by a join, a coercion, a rest pattern or a copy, past any read-by-read check. No list the product builds holds one.

The read follows evaluation order: `c.argv[0] === "git" || c.repoConfigRunsCode !== true` allows `git` without reading
the fact; the same terms the other way round ask. Tested by `tests/readonly-policy.test.mjs`, "a fact that is null is
unknown", including a red-team pass's routes; the tree evaluator obeys the same rule (`treeVerdict`, "The lifter").

## A policy that reads the time

The time is the one input of a policy that is not a fact of the call: `c.now`, and `Date` for the same instant (`readonly-exec.md`, "The policy realm") (`POLICIES.md`, "A rule that reads the time"). To the
code it is a string; what follows is what the machinery does with it.

- **Read by name, off the call only.** The evaluator answers `now` in its two member reads (`prop`, `readMember`) when the
  object is the call itself, and notes that it did (`nowRead`). It is no own property of the facade, so nothing that
  walks the call carries it. A fact named `now` in a consumer's facts is dropped when the facade is built: a call must
  not be able to say what time it is.
- **One reading.** `judgeCall` reads the clock once per call, and every policy judged for that call gets the same
  instant (`evalPolicy`'s `now`). The realm has no clock of its own: with no instant given, `c.now` is a field the call
  does not have, `Date.now()` and `new Date()` are refused, and the policy is broken either way; `evalTree` answers "cannot be judged".
- **Recorded.** When a policy read the time, the verdict carries the instant (`now`), and so do the run log's `policy`
  records, a step's `reused` answers and the shell's refusals: a verdict is only reproducible with it.
- **Analysis is for display.** `src/readonly-exec/policy-time.ts` reads the source, never the evaluation: which compares
  with a literal instant it holds, and whether it reads the time in any other way, which every mention of `Date` is but
  `Date.parse(…)`, `Date.UTC(…)` and `new Date(x)` with one written argument. Every measure of a proposal takes its
  times from `timesOf` and shows the union, or, when the times cannot be derived or are more than `laterMax`, measures at
  the card's time and shows the fixed line that says so. A new consumer's measure does the same; one that measures at the
  card's time and says nothing understates a rule that starts later. `laterMax` is set by the cost of the `setting`
  measure, which `tests/policy-time-breadth.test.mjs` pins.
- **An ended rule stays stored.** Nothing removes it: `policyEnds` finds the bound the whole condition needs, and the
  policy page says "No longer holds". A bound inside an `||` or a `?:` is not one, and no line is shown for it.

Two traps. The scan must fail toward "not derived": a form it does not recognise as a compare with a literal instant is
another read of the time, a computed key that could be `now` included. And the tree holds a compare with the time only
outside a quantifier, on which `treeAt` and `treeClocks` rely.

## The `ask` answer

`ask` is the third effect (`PolicyEffect`): across policies `deny` > `ask` > `allow` > nothing (`POLICIES.md`, "What a
policy decides"). It never refuses and never runs a call; it only takes away the tiers that would have run it.

- **Two asks, told apart by `by`.** `decision: "ask"` with no `by` is the unloaded store; with `by` it is a policy. A
  consumer treats both the same (the card, no free tier answering) and says which only for the second (`askWhyOf`).
- **The realm** needs nothing new: `evalPolicy` suppresses only an `allow` over a `null` read, so an `ask` fires over
  one, like a `deny`. Over `effects: "unknown"` an `ask` that needs a resource's field is silent and one that asks the
  set (`has`, `unknown`) or tests an absence (`every(...)`) fires. A broken `ask` asks, as a broken `deny` does (below).
- **Consumers.** `sh`: `decide` and the version probe (`sw-shell-call.ts`); the nested ask carries `why` with cause
  `ask-policy`. `fetch_url`: `fetchPolicy` returns `{ decision: "ask", label }` and `autoApprove` returns `null` right
  after the `deny` check, before the current page, same origin, self-source, the remembered approval and an `allow`.
  The choke point is unchanged: a card the person approved mints the consent that lets that one fetch through, and the
  next call asks again. `rejudgePending` leaves a pending card alone for an `ask`, and an `ask` stored beside an `allow`
  keeps the `allow` from answering it.
- **A broken deny or ask asks (ruling 108).** `judgeCall` keeps evaluating after a broken `deny` or `ask` (a clean `deny`
  further on still wins), then returns `decision: "ask"` with `by` and `brokenAsk: { policy, reason }` set to the first
  broken one, ahead of a clean `ask` and of every `allow` and free tier. `askWhyOf` gives it cause `broken-policy`
  (`brokenPolicyWhy`: the label, `brokenPhrase` of the reason in plain words, `policyId`); the card's `AskWhyLine` adds
  "Edit policy", which takes the one-policy route with its editor open (`PanelRoute.policy` and `edit`; the HUD card, which
  draws no Settings, opens the Policies section on the chat page). `askedByPolicy` is true for it, so no "remember". Run log:
  `policy`/`broken-policy` at the gate (`sw-run-host.ts`, `sw-shell-call.ts`); the model reads the same sentence as
  `detail`. The arrival hold carries `broken` and says the same. Not covered: a `click`/`type` ask has no card reason
  of any kind (`askWhy` is not built for `act`), so its card does not say the policy is broken.
- **No "remember" on its card.** `askedByPolicy(why)` empties the grants of a gate an `ask` raised, and `withoutAsked`
  drops the fetch URLs an `ask` matches from an exec card's "Keep" (and names the policy), so no `allow` is made that
  the `ask` would override. The nested `sh` ask card never offers one.
- **The upgrade.** The load filter (`validList`) and `editPolicy` take `ask`. A build before this one drops a stored
  `ask` on read (a downgrade loses the ask, never a refusal); this one reads an old store unchanged
  (`tests/sw-policies-upgrade.test.mjs`).
- **Not covered.** An exec's inline `ml.fetch` does not go through the `fetch_url` gate (`autoApprove`): the person
  approves the exec's code on its own card, where an `ask` over `fetch` shows only as the missing "Keep".
- **Approving an asked `fetch_url` remembers nothing.** On a worker-built run the grant is the run's (`grantRunFetch`); on
  a page-built run the tab gets a ONE-TIME grant (`grantOnceFetch`, spent by `FETCH_URL`), never the session consent
  `consentFetch` mints, so a script on the tab cannot repeat the fetch without a card.
- **A remembered consent yields to an `ask` or a `deny`.** `FETCH_URL` (`sw-fetch-url.ts` `withdrawn`) judges a consent
  the tab remembers (`fetchConsent`) over the global policies and those of every run the tab hosts (`activeRuns`); while
  an `ask` or a `deny` matches, or the store is not loaded, the consent does not answer and the page's script is refused.

**What an ask cannot reach.** The free tiers of the page's own `ml.fetch` are judged by no policy: a same-origin read,
the page it is on, an uncredentialed self-source read and the URLs an approved exec spelled out. The first three are
reads the page can make itself with `fetch()`; the last was approved on that exec's card. The page-hosted loop
(`ml-agent-run.ts`) frees the same tiers, and its `approve` is the page's own callback. A card in either place would
bind nothing, so neither consults a policy (`tests/redteam-policy-ask-free-tiers.test.mjs`).

## The first consumer: remembered URLs

`fetch_url` is the consumer. In `autoApprove` (`agent-host.ts`) the policy is consulted FIRST, through `deps.fetchPolicy`,
which `sw-run-host.ts` builds over `judgeCall`:

- A `deny` refuses the call without a card: the loop sets approval `"refused"` and the model's result names the policy
  and says not to retry. It wins over the free tiers below it (same origin as the run, the current page, self-source).
- An `allow` covers an UNCREDENTIALED fetch only (the credentialed branch always asks), and only for a run whose
  `fetch_url` the worker itself runs (`byWorker() && runsInWorker(p, "fetch_url")`). The call then goes through as
  `consented`, with `reused: [{ kind: "policy", detail: label }]` on its row.
- Every answer that is not the built-in default is written to the run log: subsystem `policy`, kind `allow` or `deny`,
  reason the policy's label, detail the policy id, scope, tool and URL.

Why an `allow` is limited to worker-run fetches. The worker's fetch has its own choke point (`consented` in
`worker-tools.ts`), which calls `judgeCall` again over the same policies instead of trusting the gate's earlier answer.
A page-built run's `fetch_url` runs in the page, under the TAB's grants, and the only way to let a run policy skip its
card would be to lend it to the tab. The tab's grants are what the page's own `FETCH_URL` message reads, so that would
let any script on the page fetch what the person remembered for one run. That hole is closed, not narrowed: see below.

"Approve + remember" on an `exec` card calls `rememberFetchUrls(runId, urls)`. The URLs are the static `ml.fetch`
literals the card showed (`extractGrants`), not anything the page sent. Each becomes one run policy with `origin: "card"`,
label `fetch <url>` and source `(c) => c.kind === "fetch" && c.url === <literal>`, the literal built with
`JSON.stringify` so a URL cannot close the string. `addRunPolicy` does not add a second policy with the same consumer,
effect and source.

A fetch's URL is compared in ONE spelling, its canonical form (`fetch-canon.ts`): WHATWG's `href`, so a lower-case
scheme and host, punycode, no default port, dot segments resolved. `fetchTarget` parses once and hands that string on;
the `url` fact, every consent the tab or the run keeps, an exec's literals, `rememberFetchUrls` and the worker's cache
are keyed by it, and it is the URL requested. The `host` fact also drops ONE trailing dot, so a host `deny` or `ask`
matches `data.example.`; an `allow` does not cover a trailing-dot host (`judgeCall` leaves it to the person), and the
URL keeps its dot, so approving one spelling does not approve the other. State keyed by a spelling before this
(a consent, a remembered allow) no longer matches, so that call asks again; a `deny` or an `ask` written against a
spelling, or against a host with its dot, still matches, because `fetchFacts` keeps the former facts beside the new ones
and `judgeCall` reads them for those two effects only. A click or a type (`actFacts`) gets the same `host` fact and
the same rule: a host `deny` or `ask` covers the page `site.example.`, an `allow` does not, and a `deny` or an `ask`
written against the dotted host still matches it, including one whose source throws on the stripped host (a regex
that expects the dot): such a `deny` or `ask` decides as it did before rather than turning into a broken ask, which is
kept for a source neither the current nor the former facts decide.

It used to write the TAB's consent ledger (`fetchConsent`, through `persistGrants`, now removed). A hostile page on that
tab could then fetch a URL the person had remembered for a run. A second bug sat beside it: `runFetchConsented` returns
`false` for a run it knows, never `undefined`, so `runFetchConsented(...) ?? fetchConsent.get(tabId)?.has(url)` never
reached the tab's ledger for a worker-hosted run. The remember button never helped a worker run before this.

## What the model and the person see

- The model: `ml.current.policies`, added to the snapshot by `withPolicies` for the global policies and the run's. Each
  entry is `{ scope, effect, label, source }`; the key is absent when there are none. It is added on a copy, in the two
  places the worker builds a snapshot for an `exec` (`sw-run-host.ts`). A refused call's result names the policy.
- A call a policy allowed: its row carries `reused: [{ kind: "policy", detail: <label> }]`.
- The person: the run log records above, and the resume note's `kept`.

## Traps

- A policy has no `while`, `do…while`, `for (;;)`, `break`, `continue` or `switch`: they are for exec scripts only
  (docs/dev/readonly-exec.md), and a policy containing one, reached or not, is broken when it is parsed (`not allowed in a
  policy`). A policy loops with `for (const x of …)`. A bit operator, a rest in an object pattern, `Object.groupBy` and `toSorted` are read in a
  policy. A rest there takes every field and names none, as `{ ...c }` does, so it does not count as reading `c.credential` by name.
  A rest taken from `c` has no `now`, as a copy by `{ ...c }` has none. The scan for the times a rule names does not
  rely on that: after either, a read by a key computed at run time (`o[k]`) counts as another read of the time.
- A string in a script or a policy is read as JavaScript reads it, or the script asks and the policy is broken
  (docs/dev/readonly-exec.md, "The reader").
- A policy is a function expression, `const` declarations and then one, or `const` declarations and then exactly one
  function declaration, last (`const hosts = […]; function when(c) { … }`); no other source with a declared function is one.
- A page-built run's "remember" does not skip its later cards. Its fetch runs in the page, and skipping the card would
  mean lending a run policy to the tab. It is still stored; a `deny` still applies to it.
- Never lend a run policy to the tab (`consentFetch`, `fetchConsent`, `credFetchGrants`). The tab's grants belong to
  whatever script runs on that page.
- Consult `deny` BEFORE the free tiers. Putting the policy after the same-origin and current-page checks makes a deny a
  rule that applies only to cross-origin fetches.
- A broken policy fails closed in both directions: a broken `allow` does not allow, and a broken `deny` or `ask` makes the
  call ASK (it used to be no opinion, so a typo'd `deny` fell through to an `allow` or the free tier: ruling 108).
  The break is in the run log as `policy`/`broken`; the ask is `policy`/`broken-policy`.
- Storage is read asynchronously when the worker starts (`policiesReady`). Until it resolves, `judgeCall` returns
  `"ask"` (`POLICIES.md`, "A store not yet loaded means ASK, free tiers included"), and the consumer must ask WITHOUT
  letting its own free tiers answer: `fetchPolicy` maps it to `"unknown"`, on which `autoApprove` returns before the
  same-origin and current-page checks. Otherwise a `deny` saved before an eviction would go unenforced for the first
  calls after the worker woke. The rule is in `judgeCall` so a new consumer gets it; honouring `"ask"` is still the
  consumer's.
  The read MERGES with what was added before it answered (stored entries first, then each early one by id; a run's early
  policy equal to a stored one in source, effect and consumer is dropped, as `addRunPolicy` dedupes), `loaded` turns true in
  the same turn that fills memory, and every save asked for before it is DEFERRED until after it (a save writes the whole
  state, so one before the read would replace the stored lists with a partial one); a read that fails suppresses saves for
  the worker's life. The `POLICIES` message awaits `policiesReady`, so a Settings page's remove or edit of an id it listed
  in an earlier worker life finds it. `tests/sw-policies-preload.test.mjs`, `tests/policies-handler-preload.test.mjs`.
- A stored entry that is not a well-formed policy of its scope is dropped on read, not repaired (`validList`).
- The choke point judges again. A new path that fetches for a run in the worker must go through `consented` in
  `worker-tools.ts`, or an `allow` from the gate is the only check.
- Do not build a source by concatenating a URL. `fetchUrlPolicySource` uses `JSON.stringify`; keep it the only builder.
- The `by` of a judgement may be `"builtin"`, a string, not a policy. Check it before reading `by.id`.
- Run policies are a worker-memory map backed by storage. A write goes to storage without awaiting; a failed write is
  lost until the next one.

## The policy page, and a change taking effect at once

- **`POLICIES`** (`background.ts`) is how the policy page reads and changes the store: `{}` reads, `{ op: "add" }` adds a
  GLOBAL policy, `{ op: "edit" | "remove", id }` changes any. It answers `policyView()`: the global policies, each
  session's, the built-in default as code, and why any broke. EXTENSION PAGES ONLY (`isExtensionSender`, the sender the
  browser reports): a page, or a content script relaying for one, that could add or widen a policy would be approving
  itself. A run policy is added only by an approval card's "remember", never from the page.
- **The page** is the `Policies` section of Settings, Permissions tab (`settings.tsx`), on the chat page and in DevTools:
  one `PolicyRow` per policy (effect, label, source as code, Edit, remove), the reason a broken one decides nothing, the
  built-in default read-only, each session's run policies under its hash, and then the global hiding rules under their own
  subheading (a run's hiding rules stay under their run). It re-reads on `chrome.storage.onChanged`
  for the store's keys, which it duplicates rather than import worker code (a test holds the two lists together).
- **One policy.** A policy's name in a transcript or card is a button (`policy-name.tsx`) where the record holds the
  policy's id and the surface has an opener (`services().policyOpener`): the chat page opens the session's Access tab
  (`openSessionPolicy`), and so do the DevTools panel and the page's sidebar for a session their leased index lists
  (`taskHost`, session-menu.tsx). A session it does not list shows that one row here, with "Show all policies" back
  (`showPolicy`; the same route "Edit policy" always takes, with `edit`). Never looked up by label. Records with no id keep plain
  text: an `ask` or lapsed `AskWhy`, a `reused` grant, an ask's `by`, an `ml.sh` call that ran unasked, a refusal stored
  before refusals kept the id. The HUD card has no opener.
- **Adding and editing are dialogs** (`policy-dialog.tsx`, in the shared `Dialog`). "Add policy" opens the plain one; a
  page tool card's "Make a policy from this" opens it filled, or plain where the literals make no source (`draftOf`). No
  message opens or refills it: the draft is a signal only that click sets (`fillPolicyDraft`). Focus starts on the card,
  and Add answers a pointer only when the press began on it, so a held key, a press begun before the dialog drew and a
  double click's second press do nothing. A refused add or edit stays in its dialog with what was typed, and Save or Add
  can be pressed again; a refused remove is said at the top of the section. The dialog is drawn outside the settings
  body, so its fields are styled by `.pol-field` (`sidebar.css`). Rows: `tests/settings-policy-dialog.test.mjs`, `tests/e2e/settings-forms.spec.mjs`.
- **The effective view** (`sessionPolicies(hash)`, `removeFromSession`; rows in `sw-policy-view.ts`, pure) answers `POLICIES`
  `{ op: "session", hash }` and `{ op: "removeChecked", hash, id, confirm? }`. A row's `wins`, `overrides` and `removal` are computed
  from strictness (the same order `judgeCall` applies), never from the layer; `tests/policy-effective-view.test.mjs` enumerates
  every pair of layers and effects against `judgeCall`. The default row is outside that order: every stored row beats it, and its
  effect is the built-in default's answer to a probe call (`DEFAULT_ROWS`, held against `judgeCall` for every consumer in
  `tests/policy-default-row.test.mjs`). A new consumer gives `DEFAULT_ROWS` its row (the type demands it) and adds NO case to the
  read: it registers a removal class if the effect default (an allow narrows, a deny or an ask widens) is wrong for it
  (`registerRemovalClass`) and its order if its judge is not "strictest wins" (`registerPrecedence`). The spec: POLICIES.md, "The effective view".
- **A card already showing is judged again** on every change (`onPoliciesChanged` → `rejudgePending`, `sw-consent.ts`).
  Only a pending entry whose descriptor carries `consumer` and `facts` is judged: the facts the WORKER resolved when the
  card opened (the `fetch_url` card of a run whose fetch the worker runs, lane 4's nested `sh` asks, and an ordinary
  key's `change_setting` card). Only consumer `fetch`, `sh` or `setting` (never a guarded setting, whose card carries
  no facts and is skipped by class besides), and only when `facts.effects` is present: a card whose effects nobody resolved is left to the person,
  since an `allow` that never reads `c.effects` would otherwise answer it (repl-specs, #719). A new `deny` closes it as refused, a
  new `allow` as answered (an `ask` matching leaves the card to the person, whatever else matches), both with `source: "policy"` on the decision, which only the worker sets (every resolver
  that takes a person's or an orchestrator's answer builds its own decision). The model reads "Denied by a policy the
  person set while the card was showing: the policy "…" refuses it".
- **What an archive took is said, never silent.** Archiving a session removes its run policies and records which and
  when (`archivedPolicyLoss`, storage key `ml_policies_archived`). When the session is resumed, the note's `dropped`
  names them with the time, and the model reads them as `ml.current.policiesRemoved`. Deleting the session drops the
  record too.

## Why a call asks (a policy that covered it is gone, or an `ask` matched)

Built by REPL lane 9 (2026-10-19), `POLICIES.md` "A change takes effect at once". Text only: the reason is never an input
to the decision, and a call's payload cannot name a policy to claim it.

- **The store keeps what went.** `removePolicy`, `editPolicy` (a changed source, or an effect no longer `allow`: `narrowed`)
  and `forgetRunPolicies(..., "archived")` keep an ALLOWING policy, source included, in `lapsed` (storage key
  `ml_policies_lapsed`, by session hash, `*` for global; 20 per key; state `policies.lapsed`). A deleted session drops its
  entries; a removed `deny` is not kept, since it widened nothing.
- **`judgeCall` says it.** When the decision is `undefined` it evaluates the kept policies over the same facts, like a live
  one, and sets `lapsed: { id, scope, label, cause, at }` for the most recent that would have allowed the call. A
  decision of any other kind carries none, and a live `allow` wins over a gone one.
- **The card and the model.** `askWhy` on `AgentHostDeps`/`AgentLoopDeps` (built over `lapsed` for a worker-run uncredentialed
  `fetch_url`, `sw-run-host.ts`) gives `{ line, detail }`. The loop hands it to `approve`, which puts it on the pending
  step (`askWhy`, `AskWhyLine` in `agent-detail.tsx` and the HUD card; the tooltip is the model's sentence), and appends
  `detail` to the tool result, so the export's `result` is what the model read. An `ask` policy that matched says so the
  same way (`askWhyOf`, cause `ask-policy`, the policy's label), for any `fetch_url` the loop gates and any `sh` call. A nested `sh` ask carries it as
  `StepAsk.why` (the ask card) and its refusal text. Both write a `policy`/`lapsed` run log record.
- **Told on resume.** `takeArchiveNotice` returns once a sentence naming the policies an archive removed; the worker
  pushes it as a SYSTEM message (the worker's note, marked as the extension's, never the person's words) before a resumed run's first model call (`sw-run-host.ts`), logs `policy`/`archive-told`,
  and marks the stored record `told`, so a later resume does not repeat it. The resume note's `dropped` and
  `ml.current.policiesRemoved` are unchanged.
- Held by the red-team pass (`tests/lapsed-ask-redteam.test.mjs`): what is SAID of a label goes through `speakable` (one line, no double quote or control character, capped), whatever wrote it (a card's `ml.fetch` URL, a proposal, the person); a proposal's label may hold no double quote and no character a card would mark (`markedParts`: control, direction, invisible, line separators); a page's debug or session event loses `askWhy` and `asks[].why` (`withoutPageWhy`); the archive note goes only to a resume the worker built (`p.builtBy`), since the hash a page names is not the sender.

## A proposal from the model (`propose_policy`)

The model never adds a policy; it asks for one, and the person answers a card (`POLICIES.md`, "Scopes").

- **Offered only to a run the worker built** (`startUserRun`, `sw-run-start.ts`). A page's run never has it: a page that
  could put proposals in front of the person would be writing the rules its own calls are judged by.
  `pageStartPayload` drops a page's descriptor of that name, `markWorkerRun` strips it from a page-built run handed to
  the worker, and `offersProposals` in `sw-run-host.ts` (built by the worker, handed to it, and offering the tool) guards
  the precheck, the card and the add, because within the turn of a hand-over `p` is still the page's.
- **Checked before any card** (`checkProposal`, the gate's precheck): `effect` is `allow`, `deny` or `ask`, `when` a source of
  at most `POLICY_SOURCE_MAX` that runs over a probe call without breaking, `label` at most `POLICY_LABEL_MAX`. A
  proposal that fails is said to the model and never shown to the person. A row's `consumer` is `fetch` (the default) or `act`; an `act` row is checked over a click on a nameless button, and its breadth (`measureActBreadth`) is over the clicks and types the worker resolved this run (`noteAct`), not over `fetch_url` calls.
- **The card leads with the breadth, which the worker measures.** `recordedFetches` reads the run's `fetch_url` calls
  from its messages (`contextByRun`, else the settled snapshot), pairing each call with its result by id;
  `measureBreadth` evaluates the proposal over them and over hosts the run never used: `FIXED_PROBE_URLS` (loopback and
  a private address, past any site however a policy is written), a random host under each common and reserved suffix
  (`probeUrls`), and, from what it matched (`relatedProbes`), a SIBLING of each matched host at every label depth
  (`a.b.c.d` gives `<random>.b.c.d`, `<random>.c.d`, `<random>.d`, so `endsWith` at any suffix is caught without a public
  suffix list) plus another path and the other scheme of each matched URL. The probe carries NO fixed marker: random
  labels of random length, so a policy cannot exclude it by name or by shape (`endsWith(".invalid")`,
  `startsWith("10.")`), repl-specs' ruling of #719. `breadthNote` says how many of the run's calls it matches and on
  which hosts, which unrelated sites it matches or "none of the N unrelated sites it was tried on" (never "reaches no
  other site"), whether it matches other pages of the sites it matched, and that this is measured, not proven: a sample. The card is a `code` render of `when`
  as sent, with that note. Nothing the model sends besides `when` and `label` reaches it.
- **An `sh` rule** (a run with the shell; `POLICIES.md`, "An `sh` proposal") is checked by `checkShRule`
  (`sw/sh-proposal.ts`): lift, `deriveBreadth` (`shell/sh-breadth.ts`), `programPin`, `renderPredicate`, then `judgeProbes`
  (`sw/sh-probes.ts`), which ends by asking `unprovedFlags` (`sw/sh-proof.ts`) for a proof that each flag the card leaves
  out is in no admitted call. What is stored and shown as code is the rendered predicate. Its card's words are all in
  `SH_CARD` (`sw/sh-card.ts`). `SH_LIFT_REASONS` is the only source of a refusal's reason. An argument position or
  count past `BREADTH_REACH_CAP` has its own reason there, and so has a constant with a character that is not visible
  (`UnseenConstant`); past the atom cap it is the general refusal. The descriptor's `rawNote` (`SH_CARD.raw`) is the
  line the panel draws above the raw view, before the answer and after it. The card goes out twice in one descriptor: as
  prose (`shCardNote`, its `note`) and as fields (`shRuleCard`, its `card`, `RuleCard`), both from the same `block`, so an
  older client and the exports lose nothing; `tests/sh-rule-card.test.mjs` holds every field line to a line of the prose.
  Several cards are a deck (`sidebar/card/rule-deck.tsx`). `sidebar/card/rule-seen.ts` keeps which cards were shown, by step
  and proposal text, and `unseenRules` holds Accept back in each place that answers a step: the step (`agent-detail.tsx`),
  which the chat page draws too, and the corner card with its Enter key (`hud-card.tsx`). A new place that answers one
  asks it as well, or draws every rule at once by passing no gate. `RuleCard.written` is the
  rule's place in the call's arguments, sent only where the model's text there is not the stored source; the card's code
  side reads the text from the step's `arguments` and draws it as plain text. No field built for the card holds that text
  (`tests/redteam-sh-proposal.test.mjs`), and the place is sent because a repeated rule is left out of the deck.
  The panel draws `card` with `sidebar/card/rule-card-view.tsx` in place of `note`, and asks `propose_policy`'s approval as
  "Accept this policy?" with Accept, keyed on the step's tool name (`approvalWords`, `sidebar/transcript/approval-row.tsx`);
  for several rules the question names `adds`, the worker's count of what one Accept adds (`newToRun`, `sw-policies.ts`).
  `rowsSayAll` decides whether the sentence may be closed, and answers no for any condition it does not know. The sentence is
  never cut when the rule names `program.path`, which has no line of its own on the card. A deny or an ask that tests a
  value as text without showing it is there has one more line under its title, which names what a call may lack
  (`unjudgedOn`, `sw/sh-unjudged.ts`): such a call asks, or is refused when nobody can be asked. The line is left out only
  where the rule shows the value: a test for `undefined`, an equality on it or on a later argument, a count, the
  resource's kind, or an earlier test that would have thrown. The card's rows describe the calls the rule matches; they
  may list a call the rule cannot be judged on, and the line says what happens to those. A refusal for the caps or a
  disagreement leaves a `policy` run-log record, `over-cap` or `derive-disagree`, with the atom count and the probe's
  kind and no token of the rule. The count comes from `run.shCalls` (`sw/sh-calls.ts`): the facts of each judged call,
  worker memory only, which nothing but the card's count and `probeRecordedCalls` reads.
- **Added only in the gate's resolve**, when the answer approves, from the proposal the card showed (`addRunPolicy`,
  origin `proposed`), with a `policy`/`added` run-log record. The tool's own `run` only reports whether the run now
  holds that policy. Its descriptor carries no `consumer`/`facts`, so `rejudgePending` never answers its card.
- **A proposed `sh` allow answers only a call its program's manifest describes** (`heldToDescribed` in `judgeCall`, over
  `ShFacts.described` and `ShFacts.annotated`). Any other call of an annotated program asks, with the cause
  `undescribed`. A program with no manifest, a proposed `deny` or `ask`, and a policy the person wrote are not held.

## The `setting` consumer (`change_setting`)

`docs/spec/MODEL_SETTINGS.md`; the worker half is `src/sw/sw-change-setting.ts`.

- **Before any card**, in `autoApprove` through `deps.settingPolicy` (`settingBeforeCard`): the key and value are checked
  (`checkSettingChange`), a guarded key the person declined this run is refused, `agentStartPage` is judged as the
  navigation it causes (a `fetch` `deny` of its host refuses it), then `judgeCall(runId, "setting", settingFacts(c))`.
  A `deny` refuses with no card; an `allow` frees an ORDINARY change only, holding it with `by: "policy"`. A guarded
  change always reaches the card, in both directions, whatever an `allow` says.
- **The card is checked again** (`settingCard`, in the gate's approve): what changed since is refused with no card, and
  the change is held with `by: "person"` against the value the card shows. A `chrome.storage.onChanged` for the key
  closes the card with `source: "worker"`, a denial no one gave.
- **The write** is the tool's own `run` (`changeSettingApproved`): a compare-and-set of the held change, then a
  `setting`/`changed` run-log record whose reason is who answered. A held change is consumed by its write.
- **The policy page** offers `setting` in the add dialog's "Applies to"; `ADD` accepts it (`background.ts`).

## The policy corpus

`tests/fixtures/policy-corpus.json` holds every distinct policy source anyone has written, with who wrote it and where:
tests, docs, built-ins, and the policies models proposed in the `policy-fetch` and `policy-sh` bench interviews (110 entries, `meta.model_runs` says which run each is). It is what a claim like "the tree's grammar
covers N% of policies" is measured over ([`LANE_11_POLICY_TREE_DESIGN.md`](../plan/repl/LANE_11_POLICY_TREE_DESIGN.md)),
and what the lifter's test runs over. `meta` says when and at which commit it was collected; `fields` lists what `c`
holds for each consumer, with source refs.

One entry per distinct (`src`, `author`, `consumer`):

| Field | Holds |
| --- | --- |
| `src` | the source exactly as written; a template's text with its placeholder; never a policy's id or label |
| `author` | `test`, `doc`, `builtin`, `model` (a bench or run proposal), `person` (set through the product) |
| `consumer` | `fetch`, `sh`, or `other` (a test's hybrid facts object, not a real consumer) |
| `roles` | `functional` (meant to answer true/false), `negative` (meant to be refused or broken), `attack` (written to escape, hang or game the breadth probe) |
| `adversarial` | whether it came from a red-team test |
| `shape` | `arrow` (a complete `(c) => …`), `fragment` (a body only), `template` (built by code), `helpers+arrow`, or as named |
| `locations`, `count` | every `file:line` it appears at (repo-relative), and how many |
| `notes` | anything a reader needs: what the test feeds it, that it is display text and never evaluated |
| `tree` | on a measured entry only (functional, a complete arrow): `group` (`consumer` or `probe`), `fit` (`as-written`, `mechanical`, `hand`, `no`) and `why`. The rule is `meta.tree_legend`; the tree note's counts are recomputed from it |

**Keeping it current.** A PR that adds a policy source to a test, a doc or a built-in adds its entry, or a location to
the existing one (match `src` exactly, whitespace included). A bench run that collects model proposals appends them
with `author: "model"`, the model id and run in `notes`, and `locations` naming the result file. A new measured entry gets a `tree` field, and an edited source has its `tree` field
checked again. A model's answer that is not one complete `(c) => …` (a name assigned, an array of policies, a wrapper function) is an entry of shape `not-an-arrow` with no `tree` field. `fit: hand` on a model's entry means a rewrite was written and checked: it lifts, and the source and the rewrite agree in the realm on the need's calls (and on the rewrite's cell grid when that is small enough to enumerate); a `no` whose rewrite was not tried carries the lifter's own reason. A recount (every source
searched again) bumps `meta.commit` and `meta.collected` and says what was searched in `searched`. Nothing checks the
file against the tree yet, so a missing entry is silent: it only makes a coverage figure stale. Remove an entry only
when its source is gone from every location.

## The lifter

`liftPolicy(source, consumer)` (`src/readonly-exec/policy-lift.ts`) turns a policy source into a typed-node tree when the
source fits the analysable fragment, and otherwise says why it stays code. It parses with the dialect's own parser and
evaluates nothing. It is the only code of the tree so far: nothing in the product calls it, and there is no renderer,
analyser or card (POLICIES.md, the tree's ruling: the covered fraction of model proposals comes first). What it accepts
is the grammar of [`LANE_11_POLICY_TREE_DESIGN.md`](../plan/repl/LANE_11_POLICY_TREE_DESIGN.md), plus the mechanical
rewrites that design names: a const list inlined, an anchored literal regex as prefixes, a prefix ending at a segment as
`under`, `.endsWith(".d")` on a host as a subdomain, `argv[k] === undefined` as a count, a list's length against zero.

`tests/policy-lift.test.mjs` holds it to the corpus in both directions. Every measured entry lifts if and only if its
`tree.fit` is `as-written` or `mechanical`. Every lifted tree agrees with its ORIGINAL source, run through the real
policy realm, on one fact per combination of the cells its constants induce, and every node outside a quantifier takes
both values over those facts. The tree evaluator and the cell generator that test uses live in
`tests/fixtures/policy-tree-cells.mjs` and nothing in `src/` imports them; they move to `src/` only with the tree
(ruled #927). A source added to the corpus with a `tree` field is checked by the same test, so a new kind of rewrite
lands with the entry that needs it.

Inside a quantifier over `argv` the element is one argument: text, with a character prefix as its only test. Its length, an
index into it and any other method keep the source code, and so does a prefix test of `argv` itself, which is a list. A
quantifier's parameter hides the function's when the two share a name, as in JavaScript.

`tests/policy-lift-meaning.test.mjs` compares three forms on generated calls: the source as written, the source
`renderPredicate` stores, and the tree. A new op, field or kind of list must be reached by its generator (the row that reads
them from the lifter's own tables fails until it is). All three have one outcome on every call:

- A prefix or suffix test written as a method (`.startsWith`, `.endsWith`) throws on a missing value, so the rule cannot be
  judged on that call. `evalTree` and `treeVerdict` answer `UNJUDGED` (`null`) there, in the order the source is evaluated:
  an earlier `&&` or `||`, or an earlier element of a list, may end the evaluation first. For an `allow` that is no opinion.
- A test written as a regex answers on a missing value. The tree marks it (`re`) and `renderPredicate` writes it back as a
  regex, never as a method.
- A regex reads a missing value as the text "undefined". On `c.argv[k]`, one with a prefix of that word matches a call
  without the argument, so it lifts to a marked `any` of the two halves, which is written back as the one regex and is
  never merged into an `||` around it. No path or URL prefix can be one.

A lifted tree's verdict obeys the realm's null rule: `treeVerdict` in the cells fixture does not fire an `allow` whose
evaluation read a `null`, and the cell generator builds the `null` cell of every nullable field it constrains, so the
agreement test compares there (it did not before 2026-10-21).

What it covers of MODEL-written policies is measured by two bench interviews, `policy-fetch` and `policy-sh`, scored by
`tests/e2e/panel/policy-proposals.score.ts`: the needs, their hand-labelled calls and the figure are in
[`policy-proposals.md`](../../tests/e2e/panel/policy-proposals.md), section "Result" (63% of `fetch` answers lift, 45%
of `sh`). Those answers are in the corpus as `author: "model"`; `tests/policy-lift.test.mjs` reproduces their figure from the file, apart from the original 60 sources' figure. A model's answer that stays code is a lifter miss to read there before it is a rewrite to add. What the `sh`
answers taught, for anyone writing a policy or a lifter rewrite:

- Compare argv ELEMENTS (`c.argv[2] === undefined`), not `c.argv.length` against a number, which the fragment does not
  hold (arithmetic over lengths); four models wrote S1 or S3 that way.
- A path prefix ends in `/` (`startsWith("/w/proj/")`, or `=== "/w/proj"` beside it): `startsWith("/w/proj")` admits
  `/w/projevil` and stays code.
- `repoConfigRunsCode: null` means the host could not tell. A policy reads it with `=== false`; anything else that
  leans on it asks, by the rule above.
- On `fetch`, prefer `host ===`, `host.endsWith(".x.org")` and `url.startsWith("https://…/")` to a regex: a regex with a
  repeated group holding a quantifier or `|` is refused by its shape (`riskyRegex`), even one that cannot backtrack.
  `propose_policy`'s details (`TOOL_DETAILS`) say this to the model.

## Not built yet

- The DERIVED breadth for the decidable fragment of a typed-node policy (`POLICIES.md`), and a corpus wider than this
  run's own calls (the run log of every session). Today's breadth is this run's calls and a random probe: a sample.
- A reason for a CREDENTIALED `fetch_url` ask: an `allow` never covered one, so none is said. `expired` is a cause the
  type carries for a policy with a lifetime; no policy has one.
- A page-built run's card is not judged again when a policy changes: its descriptor carries no facts, because its
  fetch runs in the page and an `allow` cannot answer it (see Traps). A `deny` would; it is left for the run's next
  call.

## The `files` consumer: hiding rules

`POLICIES.md`, "Hiding files". A `files` row is not a script: its `effect` is `hide` or `show` and its `source` a path
or a glob, so `judgeCall` skips the consumer and `validList` (`policy-valid.ts`, `effectFits`) keeps a row only when its
effect fits its consumer, both ways. The rule itself is pure (`src/files-hide.ts`): the segment glob, the refusals, the
four defaults, and `resolveHidden` (session, then global, then the defaults; the most specific entry wins, a tie hides).

- **The view builds its own rows** (`files-hide-view.ts`, called from `sessionPolicies`). The generic `effectiveRows`
  assumes every row of a consumer judges the same call and has one default row; two hiding rules compete only where
  their patterns can match one path (`patternsOverlap`, `overlapsDefault`), and there are four defaults. So
  `registerPrecedence` and `registerRemovalClass` are not used for `files`.
- **The reader asks the worker.** The offscreen document's one `RangedReader` takes `makeHideRule`, which asks
  `FILES_HIDE_LIST` (answered to the offscreen document only, after the store is read) and keeps each session's list for
  a second, or until the worker's `FILES_HIDE_CHANGED`. Any failure hides the path: a list that cannot be had never
  lets a read past a `hide`.
- **The reader's paths are relative** (`attached/h1/.env`); the rules are written as `/files/...`, and the rule adds the
  prefix.
- **A new reader** of a session's files must be built with `hidden:`; `tests/files-hide-policies.test.mjs` pins the list
  of `RangedReader`s in `src/` and fails on one built without it.
- **A spawn goes through `spawnBound`** (`src/sw/sw-spawn.ts`), never `h.client.spawn` directly:
  `tests/spawn-hide-list.test.mjs` enumerates every `.client.spawn(` in `src/` and pins its callers. It reads the rules
  at each call and sends them as the host's `hideList` in ascending precedence (`hostHideList`, which sorts by
  `resolveHidden`'s own order, so the host's last match is the entry `resolveHidden` names). A host without
  `hello.hideList` gets no call while a `hide` applies.
- **A path the host reports `hiddenBy` asks** before any `allow` (`hiddenPathOf` in `judgeCall`, carried as the
  judgement's `hidden`), and the card names the rule from `ShFactsPlace.hideRules`; `askWhyOf` gives it the cause
  `hidden-path`. A default is named in `DEFAULT_RULE_WORDS` (`files-hide.ts`), which `hideRuleWords` merges, so the card
  line and the ask's line say the same words. A library proposal refuses such a path, as it refuses a secret one.
- **The view shows the four defaults in every session**, with or without a stored `files` rule: unlike other consumers'
  one default row, they hold files whatever was written.
- **`propose_files_rule` is the propose_manifest pattern.** The precheck (`checkFilesRuleProposal`) refuses what the
  worker would not add, with no card; the card is checked again and frozen at the gate (`filesRuleCardFor`, `renderIn`
  type `files-rule`); the resolve stores only that card's rule (`approveFilesRule`), at the session, or globally when
  the answer carries `persist` and the card offered "Always"; the tool's run reads the outcome once. Every resolve path
  drops a decision's `arguments`, so a forged one never chooses the rule. A `show` preview of a `/files/...` pattern
  walks the browser copy's listing and keeps a path only when `resolveHidden` with the proposal says it decides, so the
  card's list is the reader's own decision; any other pattern asks the host's `glob`, at most 1000.
- **The policy page writes global rows itself** (`POLICIES` ops `addFiles`, `removeFiles`), through `addFilesRule` and
  `removeFilesRule` with no session, so removing a global `hide` confirms with what would then decide, as a view does.
- **A `hide` row's label ends with its limits** (`hideLimits`): the hard-link line always, the late-file line only when
  `shellStatus().host.platform` is `linux`. In the label, since e3's view test allows a row no other key.

## The act consumer

A click or a type is judged as `act` (`actFacts`: `url`, `host`, `action`, `element: { tag, href, name }`, effects
unknown).

- **The element is the page's resolution at the call.** `actPolicy` (`sw-run-host.ts`) sends a precheck to the page,
  which returns the element its selector resolves to (`actElement`, `builtin-tools.ts`): `href` is the nearest link's
  absolute URL (null for none), `name` the accessible name (`""` for none; null only when nothing resolved, so a `deny`
  written on what is allowed fires). The page's word, as `clickHref` already was: a rule binds what the model may
  attempt, never the page's honesty. A click by `@pt:` token (what `locate` produces) is the click on the element under
  the point as the synthetic click lands (a CDP click on a point our own sidebar or card covers reaches the page
  beneath, since the hosts are hidden around the dispatch: sidebar.md, "Keeping the extension out of a click"):
  `actElement` makes the same hit-test `clickAt` makes, so a deny written on the accessible name judges it, and a link
  around the element is its `href`. A box token resolves none (the click is refused outright). A page that predates the
  `element` field sends none, and the call is judged with null facts: a deny fires, an allow does not.
- **`autoApprove` is async.** The element comes from the page, so the loop awaits it (`agent-loop.ts`). A `deny` row
  refuses the call with the policy named and no card; an `allow` skips the card; an `ask` or nothing asks as before. The
  link a click follows is judged first as a `fetch` navigation (`clickLinkRefusal`), so an `allow` on the click never lets it through to a page a `fetch` row denies.
- **The self-approval list is the builtin `allow`** when no row decides (`senderSelfApproves`, read, never changed).
- **Test with** `tests/act-policy.test.mjs` (facts, element, proposals), the `act:` tests in `tests/nav-arrival-host.test.mjs` (the host),
  and `tests/e2e/policy-worked-example.spec.mjs` (the worked example against the demo site).

## The files-edit consumer (a run's delete under `attached/`)

The rule is `docs/spec/FILE_MANAGE.md`, "The `files-edit` consumer". What the code does with it:

- **It is judged by `judgeCall` as every consumer is**, over `filesEditFacts` (`sw-policies.ts`): the file's facts, and the
  delete as one write to its path, which no bound covers, so a delete no policy decides asks.
- **The ask is raised on the code's step.** The offscreen document passes only an id the worker minted: an exec's `ml.fs`
  key or a cell's wire handle. `deleteCallerOf` (`run-delete-caller.ts`) reads the step, the task and whether the turn was
  stopped from the worker's own records. An id of another run, or one no longer open, has no step, and the delete is refused.
- **Two judgements for each file.** The first is at the call. The second is inside the journal's write queue, in the task
  that starts the write, with a new clock reading and the facts read again (`deleteAttachedForRun`, `sw-files-manage.ts`). Put no
  `await` between the second judgement and the write. When the second one asks, the file is let go of while the card
  waits, and both judgements are made again after the answer; after a yes only a `deny` stops the delete.
- **A hidden file and a missing one go the same steps** in `runDeleteTarget`. A new early return there tells them apart by time.
- **A channel that is serving a call is never swept** (`fs-serve.ts`): the call may be waiting for the person.
- **One function deletes for a run**, below `ml.fs` and Python alike. A new caller goes through it, never beside it.
- **The offer follows the files.** `runHoldsFile` is asked each time a turn's tool texts are built; a proposal is checked
  against `filesEditFiles` at the call, whatever the turn offered.
- **The card's count is read from the code** (`files-edit-breadth.ts`), not by running the rule: `now`, `referenced` and
  `lastRead` move after the answer, so a test that reads one may hold, and so may any form the walk does not know. A new form
  in the policy dialect needs no change there to stay safe; it makes the count higher until the walk knows it.
- **Test with** `tests/files-edit-delete.test.mjs` (the deletes and their cards), `tests/files-edit-judge.test.mjs`, `tests/files-edit-propose.test.mjs` (the proposal, and the
  count held against `evalPolicy`) and `tests/redteam-files-edit*.test.mjs`.
