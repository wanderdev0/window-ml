# window.ml

> **Personal Side Experiment — Not a Product, Portfolio, or Research Agenda**
>
> This repository is the raw, uninspected output of an unattended LLM code-generation loop (~989,000 lines, the forks' changes included, and 4,267 commits without the forks). It started strictly out of consumer annoyance: testing what happens when you point an agent at broken AI chat wrappers and tell it to build something less irritating.
>
> * **No human inspection or maintenance has ever been performed on this code.**
> * **This is not a software product, engineering portfolio, or my actual research area.** I have no professional interest in browser tooling, sandboxes, or inference plumbing.
> * **Issues, pull requests, and engineering inquiries will be ignored.**

This GitHub account is for experimental, model-generated things. It is not where my research work goes.

## What this is now

It started as a browser extension that puts `window.ml` on web pages. The extension is still where I look at it, but
it is now one surface of something larger: a layer that sits on top of the operating system and the browser, in which
a model's calls are described, judged, run somewhere bounded, and kept by name.

LLMs wrote all of it and maintain all of it; I don't read it. My part is using it and saying what annoys me. They were
handed a few boring, canonical textbook ideas and told to assemble something from them.

| Piece | What it is |
| --- | --- |
| Browser extension | the `window.ml` API, a side panel, a DevTools panel, a popup and a chat page. Agent runs can be hosted in its background worker, with no tab at all |
| Two interpreters | a mediated JavaScript evaluator, and a fork of CPython with a restricted mode, run under Pyodide |
| Rules over calls | one algebra of effects, manifests that describe programs, and policies written as short scripts |
| Process host | [window-ml-host](https://github.com/wanderdev0/window-ml-host), a native program the browser starts, which runs processes under the operating system's sandbox |
| Relay and phone app | [window-ml-hub](https://github.com/wanderdev0/window-ml-hub), which passes sealed messages between devices, and a phone app around the chat page |
| Storage | sessions, an archive, backups, and tool results held once and referred to by pointer |
| Modified backends | forks of [Ollama](https://github.com/wanderdev0/ollama), [llama.cpp](https://github.com/wanderdev0/llama.cpp) and [OpenWebUI](https://github.com/wanderdev0/open-webui); all optional |
| The agents' own tools | a test queue for the whole machine, code search, merge checks, a benchmark runner, 36 written skills |

The rest of this page is in two parts that should not be confused. [Part 1](#part-1-mildly-curious-observations) is
the mildly curious part: things that were measured. [Part 2](#part-2-plumbing-for-old-ideas) is the plumbing, which is
most of the lines. Ideas that were asked about and never run are [listed separately](#asked-not-run).

### Size

From `node scripts/ecosystem.mjs --blame`, December 27, 2026:

| | Code | Tests | Docs | Commits | Merged PRs | Test cases |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| This repository | 288,474 | 520,767 | 74,492 | 4,077 | 2,906 | 23,924 |
| Relay | 14,473 | 3,297 | 2,465 | 77 | 67 | 57 |
| Process host | 28,382 | 25,013 | 2,025 | 113 | 103 | 667 |
| **Total** | **331,329** | **549,077** | **78,982** | **4,267** | **3,076** | **24,648** |

The first three columns are lines. The four forks (the three backends and CPython) add another 29,719 lines to their
upstreams. 98% of the commits in the table carry a Claude co-author trailer. 88% of the code and test lines ever added
are still there. The first commit is from July 4, 2026.

## Part 1: mildly curious observations

None of this is a research result. These are things that fell out along the way, mostly because once a bot has built a
throwaway rig, checking an idea is cheap. The samples are small, the tasks are mine, and most rows are one sweep.

### Models keeping a codebase working that nobody reads

What I find surprising is that it holds together. A systems project of this size is kept working by the models
themselves, with no orchestration framework and no engineer directing them: they were told to manage themselves and
given hints. The whole workflow took only nudging and a consumer's feedback, so it could plausibly be added to
models in post-training, as something they suggest setting up for themselves.

- **How it is arranged.** Several agent sessions run at once, each in its own clone and on one topic, and they message
  each other directly. Some have a role in plain words: a coordinator answers design questions and writes the rulings
  into the specs, a desk handles routine traffic, some only review, some only write tests that try to break what the
  others built, one looks after CI. A role is an instruction to an ordinary session.
- **The rules are theirs.** The sessions wrote the rules they follow ([AGENTS.md](AGENTS.md),
  [the coordinator's notes](docs/plan/repl/COORDINATOR.md), `.claude/skills/`), and turned what they kept doing by
  rote into scripts.
- **They trip over each other.** On November 8, nine test runners at once took 34 workers and 27 GB of swap, and a
  40-second suite took ten minutes. The sessions then built a queue that every local test run goes through
  ([notes](docs/dev/working-in-the-repo.md)).
- **They pass on wrong explanations.** On November 28, one agent's cleanup command ended every session on the machine,
  the browser and the editors included. Two confident wrong diagnoses were relayed, and a machine-wide limit was
  imposed on the strength of them, before anyone read the system log
  ([the case](docs/plan/repl/CASE_2026-11-28_PKILL.md)). That is one incident, not a rate.
- **They write the same thing twice, sometimes sixteen times.** Redundant copies were 2.1% of the tokens in `src/` on
  December 7, among them 16 separate implementations of turning bytes into base64
  ([notebook](notebooks/clones/duplication.ipynb)).

Whether it holds up I can only judge weakly: the parts I use daily keep working. A proper measure (regressions I
notice, whether adding a piece gets more expensive as the code grows) is not defined yet.

What I do is say what I want as a user, answer the questions the sessions bring, look at changes to the interface, and
nudge when they get stuck or start sending each other busywork.

### What models did when given these tools

By October 21 the benchmark had 2,663 scored runs over 21 models, 23 tasks and 26 sweeps, for at least $7.01 of cloud
spend ([notebook](notebooks/bench/spend-to-date.ipynb)). Some later sweeps are in the table.

| Question | What was seen | Where |
| --- | --- | --- |
| Does a model need separate tools, or is one code executor enough? | It depends on the job. On three local models, reading a page: the fetch tool got 15 of 15 in 2.3 steps, code 14 of 15 in 5.0. An exact total: the tool got 0 of 15, code 14 of 15. Given both, the local models opened with the tool in 29 of 30 runs and moved to code when they needed it | [tools into JS](notebooks/bench/tools-into-js.ipynb) |
| If every result has a pointer, do models use it? | Some of the time. In 8,299 recorded sessions, of 1,112 pointers to a call's own result, 450 were used (40%). Of 358 minted inside a script, 14 were (4%) | [recorded sessions](docs/spec/SPECIAL_OBJECTS.md) |
| Can a model say how long its own command will take? | Not well. In 13 runs of a 40 s build a model gave an estimate up front, mostly the same model; the median was 20 s, and 12 of the 13 ran past an estimate. How long the call was allowed to block (5, 15 or 60 s) did not change correctness | [lease sweep](notebooks/bench/sh-lease.ipynb) |
| How much does one sentence of prompt do? | One sentence moved the share of links put in the right place from 51% to 69% over 160 runs. A shorter prompt left 7 of 11 models unchanged, 1 better and 3 worse at first look | [links](notebooks/bench/links-prompt.ipynb), [cuts](notebooks/bench/prompt-cuts2.ipynb) |
| Do the rules models write fall into a small typed form? | Less often than predicted: 63% of their rules for fetching and 45% for shell commands, over 15 models, against predictions of 80 to 95% and 55 to 75% | [policies](docs/spec/POLICIES.md) |
| What syntax do models invent for an interactive view? | Much the same one. In 60 replies from 4 local models, tabs were nearly always `<Tabs>` and `<Tab>`, and all four wrote `sortable` for a sortable table. One reply wrote explicit state | [view interaction](notebooks/view-interaction/view-interaction.ipynb) |
| Can the decode speed of a generation be predicted? | Yes at the median, badly in the tail: 1.4% median error over 8,613 generations on 13 models, 43% at the 90th percentile. The correction from measured runs does the work | [serving decode](notebooks/bench/serving-decode.ipynb) |

### Permission as a property of the script

One known limit is the "auto" permission mode the sessions run under, which is a poor security wrapper. The
higher-level ideas in this wrapper (a permission that is a property of the script, standing rules over a call's
resolved facts, a described effect enforced as the sandbox) aim at that, among other things.

Here a script written in a subset that can only read and always halts runs without asking, and anything outside it
goes to a rule or to a person. In JavaScript the evaluator decides as it walks the script. In Python membership is
decided by running the cell: it is tried inside the restricted mode, and if it is refused, the namespace is left as it
was, the output is thrown away, and the ordinary permission check takes over.

| Measured | Result |
| --- | --- |
| Cost of the restricted CPython on 684 cells that models wrote | about 6% ([figures](docs/plan/repl/LANE_3_RESULT_H.md)) |
| The same on 14 pure-Python benchmarks | 1.66x, geometric mean |
| Recorded cells that finished with no question asked | 39 of 129 (30%), one task, six models, November 20 ([replay](notebooks/python-dialect/cell-replay.ipynb)) |
| The most common reason for asking, in that replay | `pd.read_csv`, 41 cells |

So in that replay most cells still had to ask. It ran on an older build of the fork, so it says little about today's.

## Part 2: plumbing for old ideas

These are old textbook ideas. The middle column is what had to be generated so that each could be tried at all. It is
an inventory of glue, and none of it is the point.

| Old idea | What had to be generated for it | State |
| --- | --- | --- |
| A language subset that can only read and always halts | [a JavaScript evaluator](docs/dev/readonly-exec.md) that is itself the whitelist and never compiles a string; [a CPython fork](docs/spec/PYTHON_DIALECT.md) with the gates in the object layer, [its Pyodide build](docs/dev/pyodide-build.md), a release pin, and a memory cap per cell | both in use |
| Undo | an undo log in the Python fork, so that a refused cell leaves the namespace as it was | for refused scripts only. There is no undo for effects on the world |
| Handles in place of values | [pointers](docs/dev/pointers.md) to results, points and boxes on a page, files and views; one store that JavaScript and Python both read; a table type; a small pipe language for looking at part of a result | built |
| A session that keeps its variables | [one Python namespace per run](docs/dev/python-sandbox.md), kept across cells and turns, and JavaScript names that last across a run's cells | built. Saving the namespace to disk is [proposed](docs/spec/PYTHON_SNAPSHOT.md) |
| Effects as sets, permission as a subset test | [an algebra](docs/spec/EFFECTS.md) of (operation, resource) pairs, and manifests that describe 18 programs in it, from `awk` to `wc` | built |
| Rules that are functions over a call's facts | [policies](docs/spec/POLICIES.md): short scripts that answer allow, deny, ask or nothing, for fetches, shell commands, page actions and settings; a store, a page listing them, and a way for a model to propose one | partly built |
| The operating system's sandbox | [the process host](docs/spec/SHELL.md): Seatbelt on macOS, bubblewrap and Landlock on Linux, with a call's judged effects sent along as the envelope it runs in; `ml.sh` in JavaScript and Python | built, off by default |
| Jobs that outlive the command that started them | [detached calls](docs/dev/async-calls.md): a call past its time limit becomes a task, and a finished task wakes its run | built for calls that run long. Waking on other events is planned |
| Capabilities for secrets | a registry of secrets, encrypted storage, and masking of registered values | the registry is built. A [handle](docs/spec/SECRET_HANDLES.md) an agent can use without reading the secret is not started |
| A relay that cannot read what it carries | [the hub](docs/spec/RUNTIME_HUB.md), its certificates and sealed commands, [the browser's side](docs/dev/hub-client.md), a connector that publishes a machine's telemetry, and [the phone app](docs/spec/NATIVE_SHELL.md) | built. Pairing the extension still goes through a development page, and there is no real push |
| A log of what happened | the transcript with what the model actually saw, [exports](docs/dev/export.md), an execution log, a session store, [an SQLite archive](docs/dev/archive.md) and [backups](docs/dev/backup.md) | built. Ranged reads of long sessions are partly built |
| Scheduling by predicted cost | [the Ollama fork](docs/FORKED-BACKENDS.md): what is loaded where, an event stream, hints about who is waiting, and decode-speed prediction | built. The hints are only recorded so far; placement learned from them is not built |

Permission is also a matter of where a call comes from. A page can use `window.ml` only once its site is approved, and
the background worker decides that from the sender, never from what the page says ([rules](docs/dev/site-access.md)).

### What exists only to get around the platform

A good part of the plumbing serves no idea in the table. It is there because a browser extension is allowed very
little, and each limit was met with another process, document or route:

- A page cannot call a model server on another origin, so a page's request goes page, content script, background worker,
  server, and back ([architecture](docs/dev/architecture.md)).
- The browser ends the background worker after about 30 seconds idle, and its memory with it. What a run needs to
  continue is therefore stored and read back; the rest is lost, and listed ([state](docs/dev/state.md)).
- The worker has no DOM and no long-lived worker of its own, so a hidden offscreen document hosts the Python
  sandbox, the PDF reader and the SQLite archive ([archive](docs/dev/archive.md)).
- The browser has no Python, so CPython is compiled to WebAssembly, from a fork, and shipped with its packages
  ([build](docs/dev/pyodide-build.md)).
- The browser cannot start a process, so a native program is installed beside it and started over a port, and the
  operating system's sandbox is driven from there ([shell](docs/dev/shell.md)).
- A script the page must not see or alter runs in an isolated world, in places through the debugger's protocol
  ([site access](docs/dev/site-access.md)).

### Glue for the glue

Several agents changing one codebase on one laptop needed plumbing of their own:

- `scripts/test-slot.mjs`: one queue for every local test run, at most three at once under a memory budget.
- CI split into three unit shards and four end-to-end shards.
- `scripts/mutate-box.mjs`: deliberate breaks, run on a GPU box, to see which tests notice them
  ([notes](docs/dev/mutation.md)).
- `scripts/pr-intake.mjs` and `scripts/merge-when-green.mjs`: the checklist for a change, and merging it.
- `scripts/index.mjs` and `scripts/find-clones.mjs`: finding what already exists before writing it again.
- `scripts/move-symbols.mjs` and `scripts/context-usage.mjs`: moving code without retyping it, and reading how full a
  session's context is.
- The benchmark runner and `notebooks/`, where the numbers in Part 1 come from.

The tests are not a quality claim. There are more lines of them than of code because they are how the agents avoid
breaking the rest of the glue while they add the next piece.

There is a lot of code here because code got cheap, not because building it was the aim. Expect it to be uneven and
unstable. It is disposable scaffolding; don't borrow it for anything serious.

## Asked, not run

These are ideas, not observations: nothing below has been run.

- **A context built from chosen frames.** Once every step has an address, a context can be assembled instead of only
  accumulated. From turns 1 to N, give a fresh window only 1 to N-K, and ask it what it makes of the conclusion the
  dropped turns produced. Sweeping K should show which turns the conclusion rested on. Dropping a suffix is the sound
  case; masking a block in the middle is not, because what it led to stays behind. The closest relative I know is
  [ContextCite](https://github.com/MadryLab/context-cite), which fits a surrogate model to attribute one response to
  parts of one prompt.
- **An agent that manages its own context**, collapsing old results to their pointers and expanding them when needed
  ([notes](docs/spec/AGENT_COMPACTION.md)). The nearest relative of the pointers themselves is
  [code execution with MCP](https://www.anthropic.com/engineering/code-execution-with-mcp), where intermediate results
  stay in the execution environment.
- **Exact arithmetic in a thinking block**, worked out by the engine and spliced into the output.

## If you run it

This is not a reviewed product. Nobody has reviewed the security either, including the parts meant to keep a hostile
page away from your API key, so run it in a browser profile you would not mind losing. The same goes for the
properties Part 2 states, such as a dialect that can only read and a relay that cannot read what it carries: those are
what the design intends, and no person has verified that the code delivers them. If you want to review it or
contribute, you are welcome to; I am not going to maintain it for anyone else.

Keep the extension's site access on "On click", and approve `window.ml` only for sites you trust with it. See
[the trust model](docs/API.md#security--trust-model).

Against stock Ollama and OpenWebUI the agent works; the parts that need a modified backend say "not reported" instead.
The process host and the relay are optional.

Docs: [setup](docs/SETUP.md), [backend from scratch](docs/FULL-SETUP.md), [API](docs/API.md),
[what a site gets](docs/PAGE-API.md), [what needs which modified backend](docs/FORKED-BACKENDS.md),
[notes for the agents](AGENTS.md) and [docs/dev/](docs/dev/), [building and testing](CONTRIBUTING.md).

## License

MIT. Fork whatever is useful.
