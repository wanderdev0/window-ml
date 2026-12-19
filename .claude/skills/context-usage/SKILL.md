---
name: context-usage
description: Read how much of its context window THIS Claude Code session is using right now, from the session's own transcript log (scripts/context-usage.mjs). Use before deciding whether to checkpoint or ask for compaction, and after a long stretch of reading or tool output, instead of asking the person to check.
---

# context-usage: how full is my context

```bash
node scripts/context-usage.mjs --session <session-id8> --limit <window size>
node scripts/context-usage.mjs --json --limit <window size>    # the same facts, plus the four raw usage fields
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
- Exit 1 with one line on stderr when no transcript or no usage line is found. It never prints transcript content.

Use it when deciding whether to write `tmp/CHECKPOINT.md` or ask for a compaction, not on every turn.
Tested by `tests/context-usage.test.mjs`; detail in `docs/dev/working-in-the-repo.md`.
