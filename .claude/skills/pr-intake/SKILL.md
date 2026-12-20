---
name: pr-intake
description: The fixed checklist for a PR head, run as one read-only report (state, closing keywords, footer, file class, hand-merge files, removed tests, conflict-edit merges, conflict with main, ForTest hooks, red-team files, posts and verdict, CI, the arm line), and a board of every open PR. Use before reporting a PR head, before naming a reviewer, and before arming a merge.
---

# pr-intake: the dozen `gh`/`git` checks on a PR head, as one report

```bash
node scripts/pr-intake.mjs 2564 [--session <id>] [--json]   # one line per check: ok|flag|info  <name>: <detail>
node scripts/pr-intake.mjs --all [--json]                   # the board: a row per open PR, then main's latest `tests` push run
```

Exit 0 when every check is `ok` or `info`, 1 when any is `flag`, 2 on a tool error (`--all` exits 0, or 2 when any row
is a tool error). Read-only and stateless: it posts nothing, merges nothing, writes no file or log. It fetches the PR
head and main into `refs/pr-intake/<n>` and `refs/pr-intake/base-<n>` with `--refmap=` and `--no-write-fetch-head`, so
`origin/main` and `FETCH_HEAD` do not move; it deletes both refs when that PR's checks end (also on failure; check with
`git for-each-ref refs/pr-intake`), and gives every child a 60 s timeout.

What it settles for you: the closing-keyword hits in the title, the body and each commit message, `#<n>` or an issue
URL (each is a reason to READ the text: GitHub closes only when the keyword is adjacent to the reference), a
`agent-post` footer, files only the owner merges (`.github/workflows/`, `merge-when-green.mjs`), removed test files
(a test file renamed to a non-test name counts) and removed test lines (renames off), merge commits that carry a
conflict edit, a conflict with main, `ForTest` hooks added to `src`, red-team files touched, and the VERDICT: the latest
post whose FIRST line says `Named <sha>, no change asked.` or `Reviewed at <sha>, change asked.` (the sha may be in
backticks), `ok` only at the head or behind merges that are clean AND of main (the second parent is on main).

The last line is the `merge-when-green` arm line, or `not armable: <checks>`: it needs `state`, `closing keywords`,
`hand-merge files`, `deleted tests`, `verdict`, `posts after the naming` and `CI` all `ok`. Its `--read` lists the
posts created up to and including the naming (the naming supersedes them, an earlier change asked included); a post
or inline review comment created after the naming is flagged `post after the naming: <id>`, is never in `--read`,
and blocks the arm line: read it, then name again. `--read` says you READ them, so read them first (`merge-when-green`
skill).

The board's columns: number, head sha8, branch, class, mergeStateStatus, the head's `tests` state, verdict (`named`,
`change asked`, `none or stale`), count of flags, armable. It runs one PR at a time (about 15 API calls each).

The decisions are exported functions over plain data, tested in `tests/pr-intake.test.mjs`; the `gh`/`git` layer is thin.

## Who a head goes to

A lane merges main, then runs `node scripts/pr-intake.mjs <pr>` on every new head.

When the report holds nothing open except the verdict and CI, the head goes straight to a reviewer session with the
report pasted: a re-review to the reviewer who asked, a first review to any idle reviewer. A reviewer refuses a head
sent without a report.

The reviewer posts its verdict as the first line of its comment (`Named <full sha>, no change asked.` or `Reviewed at
<full sha>, change asked.`) and tells the lane.

After a naming the lane runs the script again and arms the merge with exactly the arm line it prints. After the merge
the lane sends the coordinator one line: the PR number and the merge sha.

These go to the coordinator FIRST, not to a reviewer:

- a new builtin tool, `ml.*` member, message type or execution surface (it needs a red-team pass);
- any text a model or a person reads;
- every spec, plan or notebook PR;
- anything under a private finding;
- any flag the script raises other than verdict and CI (a hand-merge file, a deleted test, a new test hook, a builder
  edit in a red-team file, a merge with a conflict edit, a closing-keyword hit, a post after the naming);
- a flipped row assertion;
- a second red CI run;
- a host-repo or fork PR;
- any case where the script is wrong, crashes or leaves a mechanical step to a person.

A reviewer tells the coordinator only: a security gap, a disputed finding, a third return of the same PR, a wrong
script report.
