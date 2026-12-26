---
name: mutation
description: Run mutation patches on the test box and read the result - which of your deliberate breaks the named tests notice (killed), miss (survived), or give no result for. Use when a verdict or a PR rests on "a test fails without this line", instead of running mutants on the laptop.
---

# Mutation runs on the box

`docs/dev/mutation.md` has the rules and every outcome. The owner has allowed real runs for pushed commits of
public work; a PR marked private stays off the box.

1. Commit and push the code under test, and stand in a clean checkout at that commit.
2. For each mutant: edit one thing under `src/` or `scripts/`, `git diff --full-index > <scratchpad>/<name>.patch`, restore
   the tree. A patch goes in your scratchpad and nowhere else; the box's run history keeps a sent one for 3 days.
3. Pick the test files that can notice it: `node scripts/test-cover.mjs <file>`.
4. Run it in the background, a few patches at a time:

```
node scripts/mutate-box.mjs --commit <full sha> --tests "<test files>" --patch <a.patch> --patch <b.patch>
```

Read the lines it prints:

- `outcome=killed`: a named test failed with the patch and passed without it.
- `outcome=survived`: the tests ran and noticed nothing. That is a missing assertion, or a change that means nothing.
- `outcome=no-result reason=<word>`: neither. **A verdict may not rest on it: run it again, or name it as not judged.**
- `partial=yes` on the totals line: the job stopped early. Whatever the exit code, the verdict names every mutant with
  `reason=not-run` or `reason=missing-done`.

Quote only those lines. The raw log and the record it names stay on the laptop: never post, commit or print them.

`box-busy` means every slot for mutation jobs is taken: wait and send it again later. There is no laptop fallback.
