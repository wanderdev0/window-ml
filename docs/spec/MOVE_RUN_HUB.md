# Moving a run to another runtime, through the hub

**Status: PROPOSED (2026-12-09). Nothing built.** Written by the `[window-ml move-run-2]` lane from the coordinator's
brief (D6) and its two rulings of 2026-12-09: the first slice moves a run through the person's device, and a move needs
`approve` as well as `drive` on both runtimes. A spec only; the PR comes to the coordinator before it merges.

[`MOVE_RUN.md`](MOVE_RUN.md) moves a run between tabs of ONE browser and names this as its open item: "A move between
runtimes (another browser through the hub), after this exists." This file is that move. It changes nothing in
`MOVE_RUN.md` or [`TABLESS_RUN.md`](TABLESS_RUN.md); it builds on both.

**How facts are marked.** A fact read from the code at main 17fb4da4 (window.ml) or window-ml-hub `origin/main` on
2026-12-09 cites the file. A fact marked **(unchecked)** was not read in the code and is to be confirmed before the
build relies on it. A rule marked **(proposed)** is this spec's choice, not yet ruled.

## Why

A person has a run in one browser (runtime A: a laptop, say) and wants to go on with it in another (runtime B: the
desktop at work). Today the only way is to start over on B and paste or describe what A's run already knows. The
same-runtime move made "go on with this run over there" one action within a browser; this makes it one action across
browsers that share the person's hub account.

## The decisions

- **A move, not a copy.** As in `MOVE_RUN.md`: the run keeps its transcript and leaves A. At no moment may the run be
  live on both runtimes: a run that exists twice is a fork, and a fork was rejected for the same-runtime move.
- **Started only by the person, from their device**, never by a model (no tool moves a run, as in `MOVE_RUN.md`),
  never by a tool, and never by a page (no page-started message type reaches it; see the red-team list). What makes
  it the person's action is the scope it needs, below.
- **Slice 1 goes through the person's device (Q1, ruled 2026-12-09).** The device (in practice the phone) reads the run
  out of A and sends it into B, under scopes it already holds. No change to the hub, to certificates, to signing labels
  or to the test vectors, so no `@hub-compat`.
- **A move needs `approve` AND `drive` on both runtimes (Q2, ruled 2026-12-09).** No new scope name.
- **Between turns only.** Slice 1 moves a run that is paused or finished: `MOVE_RUN.md`'s shape (a). A running turn is
  refused (see "What is refused").
- **It arrives with no tab.** On B the run is a run with no tab (`TABLESS_RUN.md`); the person brings it to a tab of B
  with the same-runtime move, if they want it on a page at all.

## Who it trusts

- **The hub is trusted with nothing.** Every command of a move is a sealed command; each runtime acts on the signature
  inside the seal, never on `Envelope.sender` (`docs/dev/hub-client.md`, Traps; `seal.ts` opens and checks the chain,
  sender, signature, addressing, clock, scope and nonce in that order). The hub can drop, delay or reorder the move's
  messages and sees their sizes and timing; it cannot read, forge or redirect one. Each failure the hub can cause is a
  row in "Each half, and what each failure leaves".
- **The root is a phone, never a runtime** (`docs/dev/hub-client.md`, "WHO THE ROOT IS"). Nothing here gives a runtime a
  scope or a power to sign for the person. Slice 2's ticket (below) is signed by the person's device, never by a runtime.
- **A runtime cannot drive another runtime today, and slice 1 keeps it that way.** A runtime is paired with `may_pair`
  and `may_revoke` and NO scopes (`docs/dev/hub-client.md`), and `seal.ts` (lines 243 to 245) refuses to open a command
  whose scope the sender's leaf certificate does not carry. So A cannot send B a command that opens, and slice 1 never
  asks it to: every command goes device to runtime.

## Why `approve` and `drive` make it a person's action

A sealed command declares ONE scope, and the runtime refuses it unless that scope is the one its type needs
(`hub-runtime.ts`: `opened.scope !== COMMAND_SCOPE[command.type]` answers `forbidden`, "`<type>` needs `<scope>`"). So:

- **The move's commands are declared `approve`** in `COMMAND_SCOPE` (`session-host.ts`), as `approval.answer` and
  `policy.files` are. `approve` is the scope a person's device holds and an agent client does not by default
  (`RUNTIME_HUB.md`); it is the scope that answers for the person.
- **Each runtime also requires `drive` in the sender's granted set** (proposed): the set its allowlist leaves the
  device (`granted` in `hub-runtime.ts`, narrowed since issue as a revocation is), checked after the scope and before
  anything else. A device the person narrowed to `approve` alone answers approvals; it does not move runs.
- **Both on both runtimes.** A takes nothing out and B takes nothing in from a device that does not hold both there.

Said plainly: **this is what makes a move a person's action.** An agent client holds `drive`, and `approve` only if a
person granted it, which `RUNTIME_HUB.md` makes a person's choice per device. A person who grants an agent `approve`
has given it the move as well, as they have given it every approval; that is theirs to give, and the device list
shows it.

**What an agent client holding only `drive` gets: a refusal, the same text whether or not the run exists.** The scope
check in `hub-runtime.ts` runs before any command is dispatched, so before any session is looked up: the agent's
command declares `drive` and is answered "`run.export` needs `approve`"; signing it `approve` instead, it does not open
(its leaf does not carry the scope; `seal.ts` 245). Neither answer depends on the session it names. A red-team row
holds this.

Certificates do not tell a person's device from an agent client: both are `ROLE_CLIENT` (window-ml-hub
`identity.proto`). The scope is the only line, which is why the move rests on it.

## Which runtime holds the run, at each moment

Slice 1 is three sealed commands from the device, each declared `approve` (names provisional):

| Step | Command (to) | What it does | Who holds the live run after it |
| --- | --- | --- | --- |
| 0 | (none) | The person picks the run and the destination on the device | A |
| 1 | `run.export` (A) | A checks the run may move, measures it, and if it fits places a HOLD: no turn starts on A while it is held. Answers the package's size, SHA-256 and part count | A, held |
| 2 | `run.export` with a part index (A) | Each answer is one part of the package, each under one hub message | A, held |
| 3 | `file.put` chunks, then `run.import` (B) | B checks the SHA-256, checks the package as untrusted input, files the run under a key of its own, INERT ("arriving"): listed, not runnable | A, held; B holds an inert copy |
| 4 | `run.release` (A), naming the SHA-256 | A ends the hold by giving the run up: its live copy is gone (see "What A keeps") | nobody live; B inert |
| 5 | `run.activate` (B) | B makes the arriving run a run | B |

That is four kinds where the ruling's summary named two halves; step 5 is what keeps the run from being live twice.
**Nothing is deleted from A until B has confirmed it holds the whole package (step 3)**, and **B never runs it until
A has confirmed it gave it up (step 4).**

Reusing `file.put`/`file.have` for step 3 (proposed) buys their window of `FILE_PUT_WINDOW` (4), their resume and their
"done is the runtime's `complete`, never all sent" rule (`file-frame.ts`, `docs/dev/hub-client.md`). `file.put` is
declared `drive` (`session-host.ts`), so the chunks need `drive`; `run.import`, which is what files the run, needs
`approve`. Whether the package is a new file `type` for `file.put` or a store of its own is for the build
(`file-chunks.ts` checks a file's type **(unchecked: which types it accepts)**).

### Each half, and what each failure leaves

| Fails at | Because | What is left | What the person does |
| --- | --- | --- | --- |
| step 1 | refused (below), or A offline | A, whole, not held | nothing to undo |
| step 2 | the device or the hub drops out | A, whole, held | the hold lapses (proposed: 10 minutes after the last part was read), or the person cancels it on A |
| step 3 | B refuses, or the package is cut | A, whole, held; B holds nothing (a partial upload is kept only as `file.put` keeps one) | the device tells A to drop the hold (`run.export` cancel), or it lapses |
| between 3 and 4 | the device or the hub drops out | A, whole, held; B, an inert copy | the device resumes from step 4 when it is back; if the hold lapses first, B's inert copy is dropped when the device next speaks to B, or by the person on B |
| step 4 | A refuses (the hold lapsed, or the person cancelled on A) | A, whole and live again; B, an inert copy | the device tells B to drop the inert copy; the move did not happen |
| between 4 and 5 | the device or the hub drops out | A, nothing live; B, an inert copy | the device resumes from step 5; on B the person sees "arriving from <A>" and can make it a run themselves (it is B's person's action, on B's own surface) |

**The one rule under the table:** the run is live on at most one runtime, and the person can always reach a whole copy.
A move that cannot finish leaves the run on A, or inert on B with the person able to finish it there; never half moved,
never on both.

A hold on A, and an inert copy on B, are both visible to the person and both cancellable by them, so neither depends
on the device coming back.

## What moves, and what is lost

| Carried to B | Lost in the move (B's run has none of it) | Stays on A |
| --- | --- | --- |
| the transcript and the run's messages (its snapshot), as A's export scrubbed them (below) | the run's Python namespace: it lives in A's offscreen document; B reports it as `gone` at the next turn (`TABLESS_RUN.md`, part 6) | every per-tab grant (`fetchConsent`, `credFetchGrants`), as in the same-runtime move |
| the run's settings that are not grants: its model id, its step limit **(unchecked: the full list in the run payload)** | the `@tool:` VALUES (`tokensByRun`, worker memory): the tokens stay in the transcript and resolve to nothing on B | run origins and start-origin consent (`grantRunOrigin`): B's grants are B's |
| the names of the files the run used, as text in the transcript | point and box tokens, CDP attaches, page-world state | shell leases and their approvals: `ml.sh` on B asks again |
| | detached tasks: a run with one still running is refused (below) | policies, remembered URLs, the secret registry: each runtime's own |
| | the files themselves (`ml.fs`, `policy.files`) in slice 1 **(unchecked: where a run's files live and whether any is per run)** | |

**Registered secret values do not ride along.** A session row leaves the worker scrubbed by registered value
(`SECRET_HANDLES.md`, "A session row leaves the worker scrubbed", ruling 61; `sw-sessions.ts` scrubs before a row goes
to a sink and rejects on a failed scrub). The export is one more place a row leaves, so it goes through the same scrub:
the package carries the redaction, never the value, and a failed scrub refuses the move before step 1 places a hold.
B's registry is B's own; a secret the run needs on B is registered there by the person.

**The model is told, once, at its next turn on B** (proposed): it moved from another browser; its Python names were not
kept (the `gone` line already says so); earlier `@tool:` values are not held; it has no tab. The note names no tab of
A, by URL or by title (`MOVE_RUN.md` names each tab by bounded URL only, and A's tabs are not B's to name at all).

**The model's model.** B keeps the run's model id. If B's backend has no such model, or B's `modelFilter` refuses it,
B's resolver says so at the next turn as for any run **(unchecked: what a resume does with an unknown model today)**.

## A page's session, and the raw hash

**This section depends on #2310** (open, branch `fix/page-session-namespace`), which files a page's sessions under
`pg_` + base64url(SHA-256(origin + "\n" + hash)), the origin read from `sender`, so that a page never learns its key.
Until #2310 merges, the rule below is not on main and slice 1 refuses every page-started run.

- **A page's own session hash (its "raw hash") never leaves the machine.** It is not in the package, not in any sealed
  command or result of a move, and not on B.
- **A page-started session is never named to another runtime's page.** On B the run is a worker-held run under a key
  B assigns; no page on B can name it, attach to it, or learn that it came from a page.
- **Slice 1 refuses page-started runs** (proposed), with or without #2310: such a run carries the page's own tools and
  is the page's, and the same-runtime move hands it to the worker first (`MOVE_RUN.md`, "A page-built run"), which
  needs A's worker. Moving one is an open item, after #2310.

How A tells a page-started run from one the person started, at export, is **(unchecked)**: the run's payload or its
session key's `pg_` form after #2310.

## What the person sees

**On the device that carries it** (the phone's chat page, or the desktop chat page; proposed):

- A session's menu gains "Move to another browser…", offered only when this device holds `approve` and `drive` on the
  session's runtime and on at least one other online runtime (the device knows its own scopes; the runtimes' list is
  `runtime.info`/presence). It lists the other runtimes by their certificate label.
- Picked: "Moving to <B>: 3.1 of 7.4 MB", then "Moved to <B>" with the session now under B. A failure says which step
  and what is left, in the table's words: "Not moved: <B> refused it (<reason>). It is still on <A>."
- The phone sees the run's content in the clear while it carries it, as it does when it views the session: the seal is
  end to end between the device and each runtime, and the device is one end. It **keeps nothing afterwards**: the
  package is held in memory for the move only, never written to the device's storage or cache, and dropped when the
  move ends or fails. What the device's ordinary view of the session held before the move, it holds as before.

**On A** (the browser it leaves):

- While held: the session shows "Being moved to <B>…" with a "Keep it here" action, which ends the hold (a person's
  action on A's own surface). A message the person types to the run on A is refused with the same words.
- After step 4: the session's row says "Moved to <B> at <time>" and offers nothing to run. Whether that row stays, and
  how long, follows A's archive rule (move instead of delete, `docs/dev/archive.md`) **(proposed; unchecked: what the
  archive does with a session that left)**.

**On B** (the browser it arrives at):

- From step 3: the session is listed as "Arriving from <A>", not runnable, with "Drop it" and, after step 4,
  "Make it a run here".
- After step 5: an ordinary paused session with no tab, its transcript with a seam "Moved from <A> at <time>", and the
  Python line `gone`. "Bring it to a tab" is the same-runtime move.

Runtime labels come from certificates' durable fields, as notifications use them (`NOTIFICATIONS.md`). Text from a
certificate is text from outside: it goes into nodes or `cursorTipPlain`, never `cursorTipOn`.

## What is refused

Each refusal comes before A places a hold, so a refused move leaves nothing to undo. Proposed words in quotes.

- **A device without `approve` and `drive` on that runtime**: `forbidden`, "`run.export` needs `approve`" (or
  "needs `drive` as well"), the same whether or not the run exists.
- **A run in a turn**: "<name> is running; stop it or wait for it to finish, then move it."
- **A run with a detached task still running** (`ASYNC_CALLS.md`): "<name> has a task still running…". The task is A's
  worker's and cannot follow.
- **A page-started run** (above).
- **A run already held** (a second device, or a second move): `conflict`.
- **A run too large for the hub**: refused before anything is taken out of A, with its size and the bound.
- **The same runtime as destination**: "That is the browser it is on; use Move to tab." (The device should never offer
  it.)

### The size bound

Read from the code (window-ml-hub `crates/relay/src/limits.rs`, `Limits::default()`):

- **One message carries at most 1 MiB less 1 KiB** (`max_payload_bytes`, announced in the welcome). The relay closes the
  WHOLE CONNECTION on a payload over it (`docs/dev/hub-client.md`), so every part is measured sealed before it is sent,
  as `HubClient.command` does.
- **An account spends 8 MiB a second with a burst of 32 MiB** (`account_bytes_per_second`, `account_burst_bytes`). Past
  the burst the relay reads the account's connections more slowly rather than failing (its comment in
  `crates/relay/src/lib.rs`: a handshake is "the only work that cannot be slowed down instead") **(unchecked: the
  pacing path itself was not traced)**.
- **The package crosses the hub twice** (A to the device, the device to B), so it spends twice its size.

Proposed bound: `min(MOVE_MAX, floor(0.3 × accountBurstBytes))`: `file-frame.ts`'s `fileCap` share of 0.6
(`FILE_BURST_SHARE`), halved for the two crossings, so a move fits in the burst with the share a file upload already
leaves the account. With the default burst that is 9.6 MiB; `MOVE_MAX` is proposed at 8 MiB until a measurement of
real sessions' sizes says otherwise **(unchecked: no measurement of how large a run's package is)**. A hub that
announces no allowance (0) leaves `MOVE_MAX`, as `fileCap` does.

A run over the bound is refused at step 1, with nothing held: "too large to move through the hub: 14.2 MB; a move
takes up to 8.0 MB". The bound is on the scrubbed package as A measured it; B checks the declared size and refuses a
package whose parts come to more (`file-chunks.ts` already refuses chunks past a file's declared bytes).

## Red-team list: the move's commands as new sealed types

Each row lands as a test that fails first (AGENTS.md: a new page-started message type gets a red-team pass; these are
hub-started, and the same rule is applied to them). Most rows go in `tests/hub-*.test.mjs` over the real seal, and the
page rows in `tests/redteam.test.js`.

1. **An agent client with `drive` only** sends each of `run.export`, `run.import`, `run.release`, `run.activate`, for a
   run that exists and for one that does not: the same `forbidden` text both times, and nothing held, filed or
   released.
2. **The same agent signs the command `approve`** with a leaf that lacks it: the command does not open (`seal.ts`
   `scope`), and the runtime acts on nothing.
3. **A device with `approve` but not `drive`** (narrowed by the allowlist): refused, nothing held.
4. **Runtime A sends B a move command directly**, sealed with A's own key: it does not open (a runtime's leaf has no
   scopes). This holds slice 2's door shut until slice 2 opens it on purpose.
5. **An envelope whose `sender` names the person's device** but whose seal is another principal's: acted on as the
   seal's signer (`Envelope.sender` is never read).
6. **A replayed `run.import`** (the hub keeps a copy): the nonce check refuses it; a second import of the same SHA-256 by
   a fresh command answers "already arriving" and files no second copy.
7. **A replayed or late `run.release`**: A gives up only the run it holds for that SHA-256 and that hold; a release
   after the hold lapsed, or naming another SHA-256, releases nothing.
8. **`run.activate` before A released**: refused; B never runs a copy while A may still be live.
9. **A package that claims authority**: one whose run state carries a granted origin, a fetch consent, a shell lease, a
   policy, `nsToldAt` or any key a page may not set (`PAGE_STRIPPED_KEYS`): B files the run without it. A package is
   untrusted input, as a backup is.
10. **A package naming a session key** (of B, of A, of a page, a `pg_` key): B ignores it and assigns its own; the
    package's key reaches no index.
11. **A package larger than it declared**, or a part past the declared count: refused, nothing filed.
12. **A run holding a registered secret value**: the package contains the redaction and not the value, checked byte for
    byte; a failed scrub refuses the move before the hold.
13. **A page-started run** (and, after #2310, its raw hash): refused in slice 1; no command, result or part of a move
    carries the raw hash.
14. **A page on A or B posts a message naming a run and a runtime**: no `HANDLE_MAP` entry reaches a move command
    (`page-relay.ts`; `tests/redteam.test.js` enumerates the map without being edited), so nothing moves and nothing
    answers.
15. **The model**: no builtin tool moves a run (`check-tools.mjs` lists none), and no `ml.*` member does.
16. **Two devices move the same run at once**: the second `run.export` answers `conflict`; the first is unaffected.
17. **A device revoked during a move**: its next command is refused ("this device was revoked", `hub-runtime.ts`); the
    run is left as the failure table says for that step.
18. **A runtime label with markup or control characters**: shown as text on the device, A and B.

## The hub side

**Slice 1 needs no change in window-ml-hub, so its PR carries no `@hub-compat`.** Every command is an ordinary sealed
command from a device to a runtime; the relay's `direct()` (window-ml-hub `crates/relay/src/lib.rs`) routes COMMAND and
COMMAND_RESULT to any online principal of the account, whatever its role. No certificate field, signing label or
vector changes. The new command types are window.ml's own (`COMMAND_SCOPE`), opaque to the hub inside the seal.

### Slice 2, later: directly from A to B under a move ticket (not designed here)

The device's two crossings cost twice the package's size in the account's rate and put the run's content on the
device. A direct move sends the package from A to B once, under a ticket the person's device signs ("move run R from A
to B, SHA-256 S, before T"). What it would cost, as far as known now:

- **A new signing label** registered in window-ml-hub's `end-to-end-crypto.md` (its docs/design folder) (beside cert, hello, command,
  seal, grant, stream, …), its twin in `crates/seal`, and new vectors both ways (`tests/hub-seal.test.mjs`,
  `crates/seal/tests/vectors_ts.rs`): **`@hub-compat`**.
- **A runtime that opens a command from another runtime** only with a ticket attached: a change to `seal.ts`'s scope
  check (a runtime leaf carries no scopes), and its twin in the hub's crates.
- The relay's routing already allows A to B **(checked: `direct()` does not look at roles)**.

Slice 2 is designed after slice 1 is built and its sizes are measured; it is named here so slice 1 does not close the
door on it.

## Order

1. This spec, ruled by the coordinator.
2. #2310 merged (the page-session namespace).
3. Slice 1: A's side (`run.export`, `run.release`, the hold), B's side (`run.import`, `run.activate`, the inert state),
   the device's flow, each with its red-team rows. A's and B's sides are the same code in each browser.
4. The size of real sessions' packages measured, and `MOVE_MAX` set from it.
5. Slice 2, if the measurement says the device's crossings cost too much.

## Open

- Moving a page-started run, after #2310.
- Whether `file.put` carries the package or the package gets a store of its own.
- How long a hold lasts, and whether "Keep it here" on A needs a confirmation.
- Moving the run's files with it.
- Moving a running turn (shape (b)) across runtimes: not planned.
