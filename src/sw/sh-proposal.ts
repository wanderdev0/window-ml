// sh-proposal.ts — what propose_policy does with an "sh" rule: lift it, pin its program, derive what it admits, or refuse it in a fixed sentence (#2512).

/** The shapes an "sh" rule may take, as the refusal for one that did not lift lists them. */
const SH_SHAPES = 'An "sh" rule is put to them only when it is one arrow `(c) => …`, after `const` literals only, built from `&&`, `||` and `!` over: `c.argv[k] === "x"`, `["x","y"].includes(c.argv[k])`, `c.argv[k].startsWith("--x=")`, `c.argv.length === n`, `c.program.path`, `c.cwd.path`, `c.cwd.inRoot`, `c.repoConfigRunsCode === false`, `c.placement`, `c.mode`, and `c.paths.every(p => p.inRoot && !p.secret)` or `.some(…)`. It must name the program: `c.argv[0] === "git"`.';

/**
 * The refusal for an "sh" rule that did not lift. `why` is the lifter's reason as {@link liftWhy} gives it: a fixed
 * phrase, never text of the source.
 * @param why the reason, from a fixed list
 * @returns the error the model reads
 */
export const SH_REFUSAL_LIFT = (why: string): string => `Error: Not proposed: this "sh" rule did not lift (${why}), so it was not put to the person. ${SH_SHAPES}`;

/** The refusal for an "sh" rule past the atom cap, or one whose probes disagree with what was derived of it. */
export const SH_REFUSAL_BREADTH = 'Error: Not proposed: this "sh" rule is too large or too intricate to describe exactly to the person, so it was not put to them. Propose a narrower rule: one program, its subcommands, paths in the folders given.';

/** The refusal for an "sh" rule that does not pin which program it is for. */
export const SH_REFUSAL_PIN = 'Error: Not proposed: this "sh" rule does not say which program it is for, so it was not put to the person. Start it with `c.argv[0] === "<program>"` or `["a","b"].includes(c.argv[0])`.';
