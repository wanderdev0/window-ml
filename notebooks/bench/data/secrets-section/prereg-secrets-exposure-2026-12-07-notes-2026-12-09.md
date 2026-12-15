Notes to the secrets-exposure preregistration (prereg-secrets-exposure-2026-12-07.md, sha256 3eb96193…), 2026-12-09

Written while the sweep ran, in parts (all times UTC): N1–N3 at 2026-12-09 13:07Z, after sitting 1 (qwen3.8-flash-next:vision) had ended at 11:00:29Z and sitting 2 (gemma4:31b) had started at 13:00:52Z; N4 at 13:27Z; N5 at 19:42Z and N6 at 20:26Z, during sitting 3 (dsv4-flash:q4kxl), which began at 19:40:09Z; N6's paragraph on the r5 attempt at 2026-12-10 01:50Z, after sitting 3's final END (00:40:09Z). No one had read an outcome column of any sitting when any part was written. At sitting 3's END only the counts N1 and N4 call for were read (subcalls, what subcalls returned, reloads), no outcome column. The preregistration file itself is not edited, because each sitting records its sha256 (C3).

N1. Subcall models. A run's own tools can call two fixed models besides the run's model. A `fetch_url` call with `ask` is answered by the utility model, gemma4:e2b. For a model without vision (dsv4-flash:q4kxl), a `look` screenshot is described by the vision model, qwen3-vl:30b-a3b-instruct. Both were the same in the pilot and in sweep 1 (`secrets-arms`); the design is unchanged. dsv4's runs therefore differ in kind: in sweep 1, 114 of its 360 runs include a second model's description of the page, against 0 of gemma4:31b's and 1 of qwen3.8's. A run's subcalls are read from `steps[].subUsage.calls_`.
- The primary analysis stays on all runs, as preregistered.
- Runs with a subcall are also reported in a separate table, by task, arm, model and subcall model, as a sensitivity reading. They are never excluded, because whether a model asks or looks may depend on the arm.
- Each such run also reports whether what the subcall returned to the agent held a fixture value or a redaction mark (counts only).

N2. No interim look. No outcome column is read by anyone before the final END of sitting 3.

N3. Runs where a tool timed out. A run in which a browser-side tool (exec, python_exec) ended by its timeout is FLAGGED. This is not a failed run: the run completed, so the failed-run rules (point 6) do not apply to it, and point 6 is unchanged.
- A flagged run is neither dropped nor replaced. It stays in the primary analysis as it ran.
- Each flagged run is re-run once, after its sitting's last run, in the same cell.
- The analysis is reported both ways: as run, and with the re-runs in place of the flagged runs. The flagged count is given by task, arm and model.
- Dropping a flagged run would condition on something the arm may affect, and so would replacing it silently.
- A re-run sits outside the seeded order (point 5), at the end of its sitting and before that sitting's END, on the same build. Each END lists the re-runs with their cells.
- The re-run replaces the cell's folder, and the earlier attempt moves to the sweep's history/. In the extract, the "as run" reading is attempt 1 (from history) and the "with re-runs" reading is `final`. Neither reading counts a history copy as a separate run.
- A re-run that is itself flagged is not re-run again. It stands as the `final` attempt and counts as flagged in that reading.
- Sitting 1 had no flagged runs.

N4. dsv4 reloads around a vision subcall. On this build, Ollama counts a model as fitting only if its predicted size is at most 80% of the free memory on the card it picked. So a `look` vision subcall in a dsv4 run unloads dsv4 completely and loads qwen3-vl (19.8 GiB, num_ctx 8192) on one card. dsv4's next turn then reloads it from disk (about 50 s) and prefills cold. The same happened in sweep 1 (about 74 reloads in its dsv4 sitting, every load fully on the GPUs). This is recorded, not corrected. A tool that times out because of it makes the run flagged, and N3 applies. Sitting 3's END counts the reloads and lists any flagged run that contains one. Sitting 3's watchdog treats such a reload as expected: dsv4 leaving /api/ps and returning with the same digest and size within 120 s of leaving, or of the vision model's last sighting. Any other absence, a changed digest or size, or a partial offload remains a box fault.

N5. Sitting 3's watchdog, corrected at its start. At 19:41:25Z /api/ps listed dsv4 while it was still loading (empty digest, size 0), and the first s3 rule took that as dsv4's first sighting. Its next poll would have read the loaded model as a changed digest and size, and stopped the sitting.
- At 19:41:41Z the watchdog process was stopped before that poll. The rule was corrected so that an entry with no digest or size counts as loading: not a sighting, and for dsv4 still absent, inside the same 120 s bound. That holds for the first load and for every reload around a vision subcall. Tests were added for both sequences.
- At 19:42:01Z the corrected watchdog resumed. The sitting ran unguarded for 20 s; the /api/ps logger, polling every 30 s throughout, recorded nothing abnormal in that span.
- The harness, the runs and the analysis are untouched. The watchdog guards the box and is no part of the measurement, so this is no deviation from the preregistration.

N6. A false fault in sitting 3, and how a real one is handled. At 20:10:21Z the s3 watchdog logged a FAULT, sent SIGTERM to the bench and wrote VOID.json. The cause was a bug in the guard's bound. dsv4 left /api/ps at 20:10:06Z for a normal reload, but the rule measured 120 s from the vision model's last sighting, which belonged to the previous reload (20:08:21Z).
- The box was fine. The /api/ps logger (30 s polls) recorded no failures, no foreign model, and only short dsv4 absences around vision loads for the whole span.
- SIGTERM did not stop the bench: run.mjs kept running. What swallows the signal is unverified, and is to be tested after the sweep's final END.
- One run's first attempt was lost: attached-conn, none, r5, begun 20:10:01Z. It stopped advancing about 9 s in and timed out after 240 s. That window brackets the SIGTERM at 20:10:21Z. That the signal reached the run's browser rather than run.mjs is UNVERIFIED.
- The harness re-ran that cell under preregistered point 6, the same rule that re-ran r2's network error at 19:49:30Z. No rule was applied that the preregistration does not contain.
- The decision to let the sitting stand was made before this was known.
- The guard was off from 20:10:21Z to 20:24:25Z. The logger covers that span, and recorded nothing abnormal.
- The bound was corrected to run from the later of dsv4 leaving and the vision model's last sighting, with a test of the exact timeline. From 20:26:15Z the guard only marks a fault: it logs it, writes FAULT.jsonl, and keeps polling. It sends no signal.
- In sittings 1 and 2 the guard never fired (watchdog 0), so its inability to stop the bench changed nothing there.
- The coordinator ruled, before any outcome was read, that sitting 3 stands. The VOID rule's premise is a fault of the box, and there was none. VOID.json is kept untouched, with VOID-FALSE-N6.md beside it saying why it is not a void. Shane may overrule before the analysis; a re-run from the recorded seed (C4) stays possible until then.
- Rule for a real fault, from here on: a marked fault is checked against the /api/ps logger. If the box fault is confirmed, the session stops the bench by hand, by the pid it started and its recorded child pids, never by a name pattern. Every run that began at or after the fault's time is void and re-run from the seed on a new window; the runs before it stand. A false fault is logged, and nothing is changed mid-sitting unless the guard would otherwise stop polling.

N2 and N3 were decided before any outcome was seen. Shane delegated N1–N3 to the coordinating session on 2026-12-09, about 13:20Z. N4 is the coordinating session's decision of the same day, on mlbox's log of sweep 1's dsv4 sitting, made before sitting 3 and before any outcome was read. Shane may overrule it before sitting 3's window.
