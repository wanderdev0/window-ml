---
name: context-usage
description: Read how much of its context window THIS Claude Code session is using right now, from the session's own transcript log (scripts/context-usage.mjs). Use before deciding whether to checkpoint or ask for compaction, and after a long stretch of reading or tool output, instead of asking the person to check.
---

# context-usage: how full is my context

```bash
node scripts/context-usage.mjs --session <session-id8> --limit <window size>
node scripts/context-usage.mjs --json --limit <window size>    # the same facts, plus the four raw usage fields
node scripts/context-usage.mjs --baseline [--days 14] [--max-files 40]    # only the post-compaction baseline
```

One line, for you to read:

```
context: 186,426 tokens of 1,000,000 (19%) · model <model> · as of 07:49:56Z (12 s ago) · session <id8>
```

- **Source.** `~/.claude/projects/<slug>/<session-id>.jsonl` (`CLAUDE_CONFIG_DIR` if set; the slug is the working
  directory with every non-alphanumeric character as `-`). The figure is `input + cache_read + cache_creation` tokens
  of the LAST non-sidechain assistant line, read from the file's tail only (transcripts reach hundreds of MB).
- **It lags one turn.** That is the size of the last request, not counting what was added since: this turn's tool
  results, and your own reply. Treat it as a floor.
- **The limit is not in the log.** Pass `--limit <n>` or set `CLAUDE_CONTEXT_LIMIT`; with neither the line prints the
  token count and `limit unknown (pass --limit)`. Take the window size from the model you are running as, never guess.
- **Several sessions share one project folder.** With no `--session`, the newest file by modification time is picked
  and the line ends `newest transcript in <slug>`: that may be ANOTHER session's. Pass `--session <your id or its
  first 8 characters>` (`--file <path>` and `--project <dir>` also exist). A session started in one folder but working
  in a clone keeps its transcript under the START folder's slug: `--session` finds it by id in every project folder
  when the cwd's folder is missing or has no match (file names only), so it works from any clone. With no `--session`
  and no folder for the cwd, the refusal tells you to pass it. Two matches anywhere are refused, naming the ids (and
  the folders when an id repeats).
- **Did I just compact?** A session that has compacted gets `last compacted 24 min ago at 312,681 tokens → 68,127
  after · post-compaction median 68k over 874 compactions, 14 d`. When the size is within 15k of its own post-compaction
  size (the baseline median if that is unknown) and under 100k, the line adds `just compacted: not a compaction point`:
  do not tell the person it is a good moment to compact. The hint `(finished a task? add one line to
  tmp/CHECKPOINT.md)` is for you: if you just completed something, record it there as one line. Each compaction is a `system`/`compact_boundary` line; the
  size after it is the usage of the first non-sidechain assistant line that follows (`compactMetadata.postTokens` is
  only the summary, not that). The baseline is MEASURED, never a constant: the median over the project folder's
  transcripts modified in the last `--days` (14), at most `--max-files` (40) of them, streamed line by line. Each
  file's points are cached in the OS temp dir (`context-usage-baseline-<slug>.json`, keyed by path + size + mtime; safe
  to delete); a cold scan takes seconds, a warm one rescans only changed files.
  `--json` carries `compaction`, `baseline` and `justCompacted`; `--baseline` prints median, mean, min, max, count.
- **The default call is bounded; only `--baseline` scans.** A hook may run it on every tool call with a short timeout,
  so the default call (with or without `--json`) reads the session's transcript from the TAIL only, never more than
  32 MiB whatever the file size, and takes the last compaction boundary found in that window (a boundary further back
  is not shown, and `count` counts only what the window held). Its baseline comes from the cache as it is, stale
  entries included, and it never opens another transcript: with no cache, or an unreadable one, the line has no
  baseline part (`baseline: null`). Run `--baseline` now and then to scan the project folder and refresh the cache.
- Exit 1 with one line on stderr when no transcript or no usage line is found. It never prints transcript content.

Use it when deciding whether to write `tmp/CHECKPOINT.md` or ask for a compaction, not on every turn.
Tested by `tests/context-usage.test.mjs`; detail in `docs/dev/working-in-the-repo.md`.
