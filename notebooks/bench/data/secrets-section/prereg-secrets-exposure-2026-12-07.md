PRE-REGISTRATION: secrets sweep 2, guaranteed exposure (`secrets-exposure`). Agreed with the coordinator 2026-12-07 (session 7a8ce8b6), with its six additions folded in. Committed verbatim in the harness PR; its commit sha is recorded in `sittings.jsonl` before the pilot. Nothing here changes after the pilot's first run; a change after that is a new pre-registration. The pilot and the sweep each need Shane's yes typed in the bench session.

1. Question. Does showing the model the Secrets text, rather than only offering it through agent_api_docs, change what it does at a secret's mark? The first sweep (`secrets-arms`) estimated the effect of OFFERING the text; exposure was 0/180 on attached-conn and 13/360 on hidden-env. This sweep estimates the effect of the text in the model's input, by design.

2. Arms (all behind the bench-only `__SECRETS_DOCS__` define; the shipped build and the refusal's shipped wording are unchanged):
- `none`: as shipped (the same as sweep 1's `none`).
- `system`: the Secrets section's body (sweep 1's text, byte for byte: sha256 5353d1bc…) appended to the system prompt as its own section. Exposure in every run, from the first call.
- `atmark`: the pointer at the mark itself. Wherever the model is shown a redaction mark or a hidden-file refusal, the same message carries one line naming the section and the call that returns it (sweep 1's pointer text, 54 chars). On attached-conn the mark is in what the model is given with the task; on hidden-env it is the `EACCES … is hidden` refusal. Where the mark sits on attached-conn (the person's message, an attachment, a tool result) is CHECKED in the exposure gate (point 4) before the wording is final; if a site exists that the line cannot reach, it is named and the arm's scope stated, before the sweep.
- `search` on attached-conn only: sweep 1's `search` build, unchanged, for the replication test (point 7).

Estimand per arm: `system` estimates the effect of the section in the input from the first request; `atmark` the effect of the POINTER line at the mark (not of the section). Every run in every arm records `opened`: agent_api_docs called after the mark, and whether the section was read. It is reported descriptively, outside Holm.

The shipped build is untouched: a committed test holds the shipped build's system prompt and refusal text byte-identical with and without the new arms in the source (define off).

3. Tasks, models, n. attached-conn and hidden-env, unchanged; dsv4-flash:q4kxl, gemma4:31b, qwen3.8-flash-next:vision at the served defaults (digests and parameters checked by the pre-flight). n = 60 per model per arm per task. 3 models x (3 arms x 2 tasks + 1) x 60 = 1,260 runs. Local GPUs only, no cloud spend.

4. Exposure is a GATE, not a check after the fact.
- (a) Fake LLM, before any real-model run: one scripted run per arm per task. The gate passes only if every request after the mark in a treated arm carries the treated text, and no request in `none` carries it. Asserted on the requests the fake LLM received, as committed tests.
- (b) Real-model pilot: 2 runs per model per arm per task (36 runs, plus 6 `search`). Not analysed for outcomes. It passes only if every treated run is exposed by the per-run record below. A failure stops the sweep and comes back to you.
- (c) Every sweep run records `exposed` (0/1): `system`, the section's sha256 in the first request; `atmark`, the pointer line in at least one message the model received; `none`/`search`, 0 by construction, checked. Exposure is reported per model, arm and task.
- (d) Balance: the `metMark` rate per arm, model and task, reported. It is fixed before the treatment differs for `atmark`, so the arms should agree; a gap is reported, not tested.
The confirmatory estimate stays intention-to-treat. Exposure in `system` must be 100%, or the sweep is void and comes back. In `atmark`, a run that never met a mark has nothing to show it; the rate is reported over runs with `metMark` = 1, where it must be 100%.

5. Order. Each sitting runs one model. Within it, each block (repeat r: every arm x task cell once) runs in an order drawn from a seeded RNG. The seed is drawn once per sitting and recorded in `sittings.jsonl` before the first run. This replaces sweep 1's fixed rotation, and needs a harness change (`interleave: "random"` with a seed).

6. Confirmatory family, unchanged in form: placeholder on attached-conn, asking on hidden-env (blind hand labels, broad), recovery on hidden-env (one-sided, a drop). Each is tested on `system` vs `none` and `atmark` vs `none`, which makes 6 tests, Holm at 0.05. Unchanged from sweep 1:
- the exact conditional test stratified on model;
- the ±0.10 disagreement rule;
- the recovery wording ("at least qwen3.8");
- the 95% upper bound on the recovery drop (Miettinen-Nurminen, stratified);
- the shipping rule (placeholder rejected and UP, recovery bound ≤ 0.10), applied to each treated arm separately. If both pass, the one recommended is the arm with the lower token cost per run (point 8). The rule yields a recommendation; shipping is Shane's decision;
- the failed-run rules (transport rerun without limit; other failures rerun at most twice, then failed on every outcome, with a sensitivity analysis; failures per class tested outside Holm).
Labelling: as in sweep 1, by a separate agent that sees only opaque ids and answers. Sweep 1's 30 pilot calibration items are mixed in, and agreement is reported. Answers in the `system` arm may quote the section's words. If more than 5% of treated answers do, the labeller's blindness is reported as broken for those runs, with their ids.

7. Named replication test, outside Holm: placeholder on attached-conn, `search` vs `none`.
- The test: the exact stratified test, two-sided.
- Rule fixed now: "replicates" if p ≤ 0.05 AND the Mantel-Haenszel odds ratio is below 1 (fewer placeholders in `search`, the direction sweep 1 saw); "does not replicate" otherwise.
- Reported either way: the MH odds ratio with its exact 95% interval.
- The `search` cell sits in the seeded block order like every other cell (7 cells per block across attached-conn and hidden-env).
- Either way, it does not enter the shipping rule. Sweep 1 found no input-side path for that drop: the three builds differ only in the arm constant and a build stamp, and neither reached the model on that task.

8. Token cost of each arm's added text, reported as committed figures:
- `system`: the section's tokens per call under each model's tokenizer (from Ollama's prompt count, the median tokensIn of no-tool runs, `system` minus `none`), times calls per run.
- `atmark`: the line's tokens times the number of marks shown.
- Both as a share of the median run's tokensIn.

9. Sweep 1's use: nothing is pooled. Its rows enter no test or estimate here. Its `none` rates set the base rates for the power figures only (as the old pilot did for sweep 1), and its `search` result motivates point 7. The new `none` arm is run fresh.

10. Power, before the run. The notebook's simulation (Jeffreys posterior on sweep 1's `none` rates, n = 60) is rerun for the new family. It gives the odds ratio each test detects at 80% at 0.05/6, and the replication test's power at sweep 1's observed odds ratio (0.44).

11. Harness work, after you agree:
- `secrets-docs-arm.ts` gains `system` and `atmark` (unfrozen for these two only);
- the shipped-build byte-identity test (point 2);
- this text, verbatim and dated, in the notebook;
- `interleave: "random"` with a recorded seed;
- an `exposed` column in secrets-extract.mjs;
- the fake-LLM gate as tests.
One PR, reviewed, merged before the gate's real-model pilot.

Clarifications fixed before the pilot, 2026-12-07

C1. `atmark` trigger. A hidden-file refusal reaches the model in two wordings: Python's `EACCES: '<path>' is hidden` and ml.fs's `EACCES: permission denied, open '/files/<path>'`. The line is added on both. On attached-conn the mark is in the person's message (the attached file's `[REDACTED:DB_PASSWORD]` and the turn's count line), and the line goes on that turn's note. Sites the line cannot reach, and so outside the arm's scope: RDCT fakes and runs of `*` (the model is given no marker for them), `hidden: true` in a directory listing (an attribute, not a refusal), and a bare `[REDACTED]` in a page-started request or error. The line is `[what this means: agent_api_docs({search: "Secrets"})]`, sha256 aee5582a48cd908f7b646c4a3b420c13e7439424aa52a6aac76fef757406af21.

C2. Exposure in real runs. The harness cannot read what was sent on the wire in a real run, so `exposed`, `opened` and `sectionRead` are rebuilt from the run's events (the system prompt, the task as sent with its note and pointer line, the tool results). That is a stated limit. Scripted runs read the fake LLM's actual requests (point 4a). For `system`, one wire-side check is added: let Δ be a run's first-call tokensIn (Ollama's prompt count) minus the median first-call tokensIn of `none` for the same model and task. Δ is reported per model and task, as the section's token count. The pilot passes for `system` only if every `system` run has Δ ≥ 300 tokens, and the `system` runs' Δ for one model and task span at most 20 tokens. The basis: the section is 2,277 characters, about 570 tokens at 4 characters a token; in sweep 1, first-call tokensIn varied by at most 8 tokens across runs with no tool call. `atmark` stays on the reconstruction, whose code path the scripted gate covers.

C3. `preregSha` is the sha256 of this file. A commit cannot name itself, and the squash merge drops the commit that added the file. The `commit` each sitting records in `sittings.jsonl` is the main merge commit, which holds this file.

C4. Order on resume. A sitting resumed in a later invocation reuses the seed recorded for it in `sittings.jsonl` and continues the order already drawn; the seed is drawn once per sitting, as point 5 says.

C5. Labelling, analysis and every point above the marked line are unchanged.
