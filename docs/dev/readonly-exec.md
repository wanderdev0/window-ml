# The read-only `exec` dialect

How `exec` runs a script with no approval prompt, what that promises, and what it is for. Keep this file current: any
change to `pointer-macro.ts`, `readonly-exec.ts` or `readonly-exec/` that changes what a script can do changes a
section here. The original design spec is [`docs/spec/READONLY_EXEC_SPEC.md`](../spec/READONLY_EXEC_SPEC.md); it
describes v1 and is out of date on most of the grammar.

## Where things live

`src/readonly-exec.ts` is the entry every caller imports: `evalReadonly`, plus a re-export of every public name
below, so nothing outside the folder imports `readonly-exec/` directly. The pieces:

| File | Holds |
| --- | --- |
| `readonly-exec.ts` | `evalReadonly`: builds the root scope, parses, runs the evaluator, restores on failure, attaches the failing line and, on a long line, the piece of it the throw came from (`execErrorExcerpt`) |
| `readonly-exec/limits.ts` | the refusals (`NotInDialect`, `Denied`, `NeedsPage`) and the resource stop (`ResourceStop`, an error the model reads, not a refusal), the halting rationale and bounds (`STEP_BUDGET`, `MAX_COLLECTION`, `MAX_STORED_CELLS`, `MAX_STRING`, `MAX_CALL_DEPTH`, `PIPE_CHARS_PER_STEP`), `riskyRegex` |
| `readonly-exec/regex-cost.ts` | `regexWork`/`regexSteps`: the bound on one regex search's backtracking over its input, and `REGEX_UNITS_PER_STEP` (the Halting row) |
| `readonly-exec/replace-size.ts` | `replaceWorstCase`/`replaceSize`: how many characters a String `replace` will build, counted before the host builds it; the evaluator's `replaceCharge` and the pipe's `sed` both use it (the `replaceCharge` row) |
| `readonly-exec/read-script.ts` | `readScript` and `readPolicy`: acorn reads the source, `CONVERT` turns its tree into the dialect's nodes and refuses every kind it does not list |
| `readonly-exec/policy.ts` | what may be read, called, built and written: `DENIED_PROPS`, the method gate (`BY_KIND`, `kindOf`, `methodAllowed`, the Set/Map brand checks), `CALLABLE_ROOTS`, `isWritableTarget`, `SAFE_CONSTRUCTORS`, `MUTATING_METHODS`, `ANSWER_METHODS`, `ML_READONLY_METHODS`, and `mlFacade`, the `ml` object the dialect sees |
| `readonly-exec/print.ts` | the print boundary's helpers: `abridgeRow` (`ABRIDGE_OVER`), `PrintSwap`, `describeSwaps` and the JSONPath that names a substitution |
| `readonly-exec/evaluator.ts` | the `Evaluator` (scope, reads, calls, writes, ownership, iteration guard, `printable`) and its two drivers, `runAsync` and `runSync` |
| `readonly-exec/policy-realm.ts` | `evalPolicy`: a policy over one call's facts in the `policy` realm, the `c` facade, the parse cache, `POLICY_STEPS` |

## What it is for

The agent's `exec` tool runs JavaScript in the page, so every call needs a human's approval. Most of what models
write there is a read-only survey: query the DOM, filter, map to a summary. Approving those one by one is friction,
and on a Trusted Types page (Gmail) the normal `eval` path cannot run at all.

So a survey is first handed to a small interpreter for a subset of JavaScript. If the whole script is inside that
subset, it runs there and its result is the tool's result, with no prompt. If anything is outside it, the interpreter
throws, nothing it did is left behind, and the script goes to the normal approval gate and real `eval`. A gap in the
dialect costs a prompt; it can never cost a side effect.

Good for:

- DOM surveys: `querySelectorAll`, attributes, text, computed style, geometry, shadow- and iframe-piercing queries
  through `ml.queryAll`.
- Computing over what was read: filtering, grouping into a `Map` or an object, sorting, string and regex work.
- Reading the run's own earlier outputs (`@tool:` pointers, `ml.dereference`) and its own setup (`ml.config()`,
  `ml.getModel()`, `ml.ps()`).
- Curating the run's answer (`ml.answer.add(…)`).
- Finding where a long text talks about something: embed its pages with `ml.embed([...])` and `rank` them against a
  query, within the caps below.
- Running programs and reading what they printed: `ml.sh.run(argv)` and `ml.sh.read(...)`, in the WORKER's survey only (docs/spec/SHELL.md,
  "Approval"; ruled 2026-11-14). The members are rebuilt from those two names (`SH_READONLY_METHODS`, `mlFacade`), dispatched by
  identity (`onSh`, evaluator.ts), and handed a plain COPY of their arguments; `put` is not on them, so a script naming it is put to the
  person whole. The script being free says nothing about its calls: each one is judged when it is made (`judgeCall("sh", …)`, a policy
  or the built-in default lets it run, no opinion raises a nested ask the script waits on, a deny throws a catchable error with
  `code: "Denied"`), and a program's time is the host's, not the step budget's. Which script takes which route: one that stays inside the worker's dialect is
  ANSWERED in the worker (`readonly-worker` / `no-page-reads`, no approval of the script, each call still judged); one that reaches past the
  dialect BEFORE any call goes to the approval gate and then runs isolated (`script-isolated`), never to the page's world; one that does
  so AFTER a call has started is stopped with a final result and not run again ("ml.sh in the worker's survey", below). Tests: `tests/readonly-sh.test.mjs`, `tests/ml-sh-survey.test.mjs`.
- Reading a detached task's output so far: `ml.tasks.tail(id, { lines? })`, in the WORKER's survey only ("ml.tasks.tail in a survey", below).
- Reading and changing the run's kept values: `ml.vars.get`, `keys`, `set` and `delete`, in the WORKER's survey only, with every change held
  back until the script has ended for good ("ml.vars in a survey", below).
- Reading the run's own files: `ml.fs.readFile` with a text encoding, `readdir`, `stat`, `lstat`, `access`, `realpath` and `statfs`, in the
  WORKER's survey only ("ml.fs in a survey", below).
- Walking a nested structure recursively, to a bounded depth.

Not for, and falls back to approval: anything with an effect (a click, typing, a fetch of a new URL, changing the
page), a long computation (use `python_exec`; one that does not fit the step budget ends with an error, not a prompt), classes, generators, `await` inside a callback, and
calling a function stored on an object.

## The contract

These hold for every script, and every extension of the dialect has to keep them. Each has adversarial tests in
`tests/readonly-exec.test.mjs`.

1. **Read-only with respect to the page.** Nothing outside the script changes, with one exception: `ml.answer`,
   the run's own answer set, which a survey may curate. It starts one kind of request and no other: `ml.embed`, to the
   configured embedding model through the worker, never at a URL or model the script names ("ml.embed: the one live
   call" below).
2. **A failed attempt leaves nothing behind.** That is what makes trying the interpreter first safe. The only
   thing a survey can change outside itself is the answer set, and `evalReadonly` restores it when the survey
   falls out of dialect. An `ml.embed` it made has spent the embedding server's time, within the caps, and changed
   nothing anything else reads.
3. **No escape.** No string is ever compiled, the realm (`window`, `Function`, a constructor chain) is unreachable
   through the object graph, and no effectful method can be called.
4. **Every script halts, and its cost is bounded.** Two separate properties; see [Halting](#halting).
5. **Deterministic in its inputs.** The inputs are the page, what `ml` reads return, and the clock (`new Date()`).
   There is no randomness: `Math.random` is not callable.

## Three stages

A script goes through three passes, each of which can refuse it.

### 1. The pointer macro (`pointer-macro.ts`)

Models write `@tool:abc1234` inline as though it were JavaScript, because that is how a captured output is named
everywhere else they see it. It is not JavaScript, so the macro reads the script with acorn given one addition (a
pointer in code is one name) and rewrites each before anything else reads the text. The dialect's own reader does not
know pointers: one the macro leaves as written is not JavaScript there, so the script asks.
How the script is parsed, and what happens to one acorn refuses: [pointers.md](pointers.md), "The pointer macro's
parser".

- Every `@tool:` reference in CODE position becomes `ml.dereference("@tool:…")`. The three reference forms (quoted
  label, 7-hex id, bare tool name) come from the same grammar sources the rest of the pointer machinery uses.
- Strings, template text, comments and regex literals are skipped, and `${…}` inside a template is code again. A
  pointer inside a log line stays text.
- The expansion is a fixed template naming one method. Nothing in a payload chooses what gets called.

`dereference` is in the dialect's read-only `ml`, so a pointer read is free. That is the reason the macro runs
before the dialect: without it, `@tool:abc` is a syntax error and the survey falls to approval, while the same read
spelled `ml.dereference("@tool:abc")` is free. The macro would be teaching the model the expensive spelling.

In a run the worker built, `execSource` (`src/sw/exec-source.ts`) runs the macro and then reads an unquoted JSX template
of `ml.view.compile` as a string ([PROVENANCE_TEMPLATES.md](../spec/PROVENANCE_TEMPLATES.md), "A template written as
JSX"). The dialect gains no construct: it is given the script with the string, as every other reader of the script is.

In the dialect a pointer read is a value, because facade calls are awaited for you. On the approved path (real
`eval`), `tools.ts` resolves every pointer the script mentions before it runs, so there too `@tool:abc.length` is a
number and not `undefined` read off a promise.

`ml.dereference` reads whichever run's resolver is BOUND (`currentDeref` in `tool-exec.ts`), which is what stops a
page's own console from reading a run's outputs. `executeTool` binds it during a tool call, but the read-only attempt
runs before any tool call, so both call sites bind it themselves with `withRunDeref`. Until they did, every pointer
read in a survey threw and went to the approval gate, on both paths, while the dialect's own tests (which stub `ml`)
passed.

### 2. The reader (`readonly-exec/read-script.ts`)

**A script the dialect cannot read as JavaScript reads it asks first.** acorn reads the source as JavaScript, and
`CONVERT`, a table keyed by acorn's node kinds, turns its tree into the nodes the evaluator walks. The table is the first
whitelist: a kind it does not list throws `NotInDialect`, and so does a text acorn refuses, so the table can be
incomplete and stay safe. Where a string, a comment, a regex or a statement ends is acorn's answer, never ours.

- acorn runs with the pointer macro's options (`EXEC_PARSE`), no loose mode, at one exact version.
  `tests/readonly-reader.test.mjs` lists every node kind the installed acorn can make as converted, a part of one that is,
  or refused, so a version that brings a new kind fails there until someone decides.
- V8 is the judge, not acorn: the same file runs hand-written shapes and generated scripts, respaced at their token
  borders with line breaks and comments, in both, and a different answer without a refusal fails. A change here, and a
  new acorn version, reruns it.
- The parser is `ScriptParser` (`pointer-macro.ts`), the one the macro reads the same script with: acorn with two places
  corrected where it takes a dividing `/` for a regex ([pointers.md](pointers.md), "The pointer macro's parser"). They
  share it so that one script has one reading: the text the macro took for code is the text the dialect runs. It adds no
  syntax. Only the macro's own extension of it reads a pointer as a name, so one left as written is refused here.
- An HTML-like comment (`<!--`, `-->`) is refused.
- Literals have the value JavaScript gives them. Legacy octal (`"\1"`, `010`) and a BigInt are refused.
- **A string in a script or a policy is read as JavaScript reads it, or the script asks and the policy is broken.**
- A name read in the block that declares it further down (`let v = 0; { const w = v; let v = 2 }`) is refused. In a
  nested function it is refused when an outer name of that spelling exists: the script's by the reader, the
  environment's or an earlier exec's by the evaluator, when the read is reached. Two arrows may name each other.
- A `var` is read directly in a function's body or the script's. In a block, a branch or a loop it is refused, and
  `using` is refused everywhere.
- A function declaration is read directly in a function's body or the script's. It exists before the first statement
  there, and the last of one name is the one that exists. In a block, a branch or a loop it is refused: JavaScript
  also gives its name to the function around the block. Known difference, in the asking direction: a declared function
  can be called before a name it reads from outside has been declared; JavaScript may answer, the dialect asks when
  that read is reached, and it never reads the environment's or an earlier exec's name of that spelling.
- `arguments` is refused wherever it is read.
- `new X` builds the builtin X, so it is refused where the script or an earlier exec declares a name X.
- Known difference: a member read of `null` or `undefined` (`const a = null; return a.b`) is `undefined` in a survey,
  where JavaScript throws. A policy is strict: it breaks.
- Known difference: a caught error gives a script its name and its message, so its `stack` reads as `name: message`.
  `JSON.stringify` with `stack` in a list of names, or with an object or a function in it, asks.
- A refusal of a text that is not JavaScript quotes at most one character of it, and gives the line.
- `readPolicy` also reads zero or more `const` declarations followed by exactly one function declaration, the last
  statement, as a policy whose function that is. In any other policy a function declaration is refused.

What each statement JavaScript ends at a line break, and each statement keyword the dialect lacks, gets:

| Written | Read as |
| --- | --- |
| `return` and a line break | `return` of `undefined`, as in JavaScript |
| `a` and a line break, then `++b` or `--b` | two statements, as in JavaScript |
| `break`, `continue`, with or without a line break after | one statement, as in JavaScript |
| `throw <expression>` | one statement that asks when it is reached; its expression is never evaluated |
| `throw` and a line break | refused, a syntax error in JavaScript |
| `do … while (…)` without a `;` | as in JavaScript |
| `with`, `debugger`, `class`, `function*`, `yield`, a label (`break` with one too) | refused before anything runs |

- Expressions: literals, identifiers, member access (`.x`, `?.x`, `[e]`,
  `?.[e]`), calls (`f(a)`, `?.(a)`, spread arguments), arrows and function expressions, array and object literals
  (with spread and shorthand; a key is a name, a string or a decimal number, which becomes the string JS makes of it,
  `{ 1.50: x }` is `{ "1.5": x }`; a `__proto__` key is refused in every spelling, since it would set the new object's
  prototype to a value the script did not build), `new Ctor(…)` for a bare name, unary `! - + ~ typeof`, binary arithmetic, comparison and the bit operators `& | ^ << >> >>>`,
  `**` (tighter than `*`, right-associative; an unparenthesised unary operand on its left — `-2 ** 2`, `await x ** 2`
  — is refused, as JavaScript refuses it; a BigInt operand is refused because its cost grows with the exponent inside
  one operation), `&& || ??`, the ternary, `await`, assignment (`=`, `+= -= *= /= %=` and `&= |= ^= <<= >>= >>>=`) and `++`/`--`, prefix or
  postfix, whose target is either a member of a container the script built or a bare name the script declared. A compound
  assignment runs in JavaScript's order: the object and the key once, then the old value, then the right side, then the write.
- A bit operator takes each operand through the same conversion check as `-`, so a page object is refused before its `valueOf` runs. A BigInt
  operand asks, except with `>>>`, which is JavaScript's TypeError. `&= |= ^= <<= >>= >>>=` follow the rule of `+=`.
- Statements: function declarations, `const`/`let`/`var` of one or several names, each with a value (`const a = 1, b = a`), or with none after `let` (`let x;` is `undefined`; `var x;` asks;
  a name may be a shorthand array or object destructuring pattern; `declarators` makes one node of each), `if`/`else`, `for (const x of …)` (the loop variable a name or the same shorthand pattern, `for (const [k, v] of
  Object.entries(o))`, bound per iteration through `bindPattern` like a `const`), `try`/`catch`/`finally`, `return`, blocks, expression statements. The value of
  a program is its last expression statement or its `return`.
- `while (test) body`, `do body while (test)` and `for (init; test; update) body` (ruling 104, "Halting"), in the EXEC realm only: a policy that contains one is refused when it is parsed (`policy-realm.ts`), and so are `break` and `continue`. Every turn spends steps like any node, so the step budget bounds them; the one refusal made at parse time is a loop that cannot end (`while (true) {}`, below). `break` and `continue`, unlabelled, go to the nearest loop; a label is refused where it is read, and a loop that reaches a `throw` asks.
- `switch (x) { case a: … default: … }`, in the EXEC realm only. The cases are tried in the order written, each test compared with `===` and
  charged as one; `default` may stand anywhere and is taken only when no case matches; a case without a `break` goes on into the next. A `break`
  leaves the `switch`, and a `continue` goes to the loop around it. A `const`, `let`, `var` or `function` directly in a case asks: a `switch` is one
  scope, where a skipped case leaves its name unset (a `var` reads `undefined` there, the others throw), and the evaluator would read an outer name.
  In braces a `const` or `let` is read.
- `{ a, ...rest }`: `rest` is a new object of the script's own, holding the source's own enumerable properties that the pattern does not name, each
  read through the member-read guard and charged a step, as `{ ...o }` copies them (`copyFields`): a source with an own `__proto__` key asks in both.
  Both take the source's names once and ask for each again at its turn: a key an earlier getter deleted is not in the copy, nor is one it added.
  With a rest, `null` and `undefined` throw a TypeError, as in JavaScript.
- `Object.groupBy(items, f)`: the items are judged as `Array.from`'s are, `f`'s answer as a key of an object is, and the result and its groups are the
  script's own; a group named `__proto__` is an own key of an object that has no prototype. `toSorted(f)` is judged and charged as `sort` is, and builds
  a new array, so it may be called on an array the script did not build.
- In a `for (init; test; update)` each part may be left out; a missing test is a test that is always true. What its `let` declares is copied into a new frame
  before each turn's test, so a function made in one turn keeps that turn's value, as in JavaScript; a copied name spends a step. A `var` there asks, and so does the comma operator.
- Deliberately absent: `for…in` (a prototype-chain read), the short-circuiting
  compound forms `||= &&= ??=` (whether the write happens at all depends on the value, and a form whose effect you
  have to evaluate the operand to predict is the wrong one for a dialect that exists to be predictable), classes,
  generators, getters, labels, `throw`, `this`, `delete` of anything but a name an earlier exec left.

#### Assignment to a bare name

A binding the evaluator created has no existence outside it, so writing to one cannot be observed by the page —
the same argument that already lets a script build an array and push to it. Without this, one `let n = 0; … n += 1`
sent an entire read-only survey to the human gate, which is the counter idiom a model reaches for constantly.

What makes it safe to tell apart is the SCOPE SHAPE. Frames are a prototype chain of plain objects, one per block,
loop iteration and arrow call. The frame at the end of that chain — the host's `document`, `ml`, `Math`, `console` —
is built with `Object.create(null)`, and the script is given a frame of its own over it. So "does this name belong
to the environment?" is answered by `Object.getPrototypeOf(frame) === null`, not by a list of names that would go
stale the next time one is added.

Three refusals, each a different way the page could otherwise be reached:

| | why |
| --- | --- |
| `document = 1`, `ml += 1`, `Math++` | the name resolves to the null-prototype frame |
| `leaked = 1` | nothing declared it; in real JS this creates a global, so here it is refused rather than created |
| `const n = 1; n = 2` | accepting it would make the dialect compute a value real JavaScript would not |

The target is resolved BEFORE the right-hand side is computed, so `ml += 1` is refused rather than coercing the
facade on its way to a refusal and reporting "Cannot convert object to primitive value" — a runtime error about the
wrong thing. Const-ness is tracked as an own, non-enumerable `Set` per frame: read through the prototype chain it
would be the ENCLOSING frame's set, and an inner `const x` would freeze an outer `let x` that merely shares its name.

Rebinding launders nothing. `owned` is a property of the VALUE, not of the name holding it, so moving a DOM node
into a local changes nothing about what may be written through it, and a method lifted off a host object stays the
inert `METHOD_REF` sentinel however many names it passes through.

### 3. The evaluator

The `Evaluator` class (`readonly-exec/evaluator.ts`) walks the AST, consulting the tables in
`readonly-exec/policy.ts`. It is where every read and call is mediated, and where ownership and halting
are enforced.

**Scope.** The root scope holds `document`, `Array`, `Object`, `JSON`, `Math`, `String`, `Number`, `Boolean`,
`Promise`, the parse and test functions, `console` (captured, not the real one), `getComputedStyle` bound to the
page's view, and `ml` (a facade, below). Nothing else is reachable by name: an unknown identifier is `Denied`.

**Reads.** Every property read goes through `guardKey`: `DENIED_PROPS` (`constructor`, `__proto__`, `prototype`,
`ownerDocument`, `defaultView`, `contentWindow`, `location`, `cookie`, `window`, the CSS-object hops back to a document,
…) throws, whether the key is static or computed at run time. A symbol as a computed key asks, in a read, a write and a
change alike. A method read as a value becomes `METHOD_REF`, an inert stand-in that is truthy and typed `function`, so
`el.closest && el.closest('x')` works, but calling it throws, so a method can never be carried past the call gate. A
live DOM collection read as a property becomes a real array; a DOMTokenList (`classList`) does not (below, "A token list
keeps its kind").

**Calls.** A call runs only if one of these holds:

- `obj.method(…)` where the method is allowed FOR THAT KIND of receiver (`BY_KIND`): DOM queries on an
  element, array methods on an array, string methods on a string, `Set`/`Map` operations on those,
  `Object`/`JSON`/`Math` statics on those namespaces, `console` on the captured console. See
  [Scoping](#the-method-gate-is-scoped-by-receiver) — this used to be one flat list of names and the flat
  version was the bug;
- a method of the `ml` facade or the `ml.answer` facade, checked by identity (`obj === this.ml`), so their names
  never become callable on anything else;
- a name in `CALLABLE_ROOTS` (`String(x)`, `Number(x)`, `parseInt`, `Array(n)`, `getComputedStyle`, …);
- `new` on a name in `SAFE_CONSTRUCTORS` (`Set`, `Map`, `Array`, `Date`, `RegExp`, …), resolved by name so it
  cannot be rebound;
- a Date's reads and formatting (`getTime`, `toISOString`, `toLocaleString`, the `get*`s), never a `set*`, and the
  statics `Date.now`/`Date.parse`/`Date.UTC`; a number's `toFixed`/`toPrecision`/`toLocaleString`. Added 2026-10-08
  after gemma4 and qwen3.8 wrote exactly these reading `ml.current` and fell out of the dialect each time. A Date is
  recognised by BRAND (`Date.prototype.getTime.call` throws on anything else), not by its `toString` tag, which a
  page object can claim; `tests/readonly-dates.test.mjs`;
- the `Number` statics `isNaN`, `isFinite`, `isInteger`, `isSafeInteger`, `parseFloat`, `parseInt` (`NumberCtor`, by
  identity like the other namespaces). Added 2026-10-24 with the `for…of` pattern, the number key and `riskyRegex`'s
  exact count, after the artifacts spike's panel wrote each and fell out (`docs/plan/artifacts/SPIKE.md`, Q4);
  `tests/readonly-idioms.test.mjs`. `Math.random` was the fourth miss and stays out: it breaks property 5 of the
  contract (no randomness), so it belongs to the artifact realm, not to every realm;
- one of the script's own arrows, called directly or handed to a host method as a callback.

### The method gate is scoped by receiver

The allowlist was one flat set of NAMES, allowed on every object the dialect could reach, and that was never
what anyone meant: `querySelector` on a string and `map` on an element were already nonsense — they were
simply nonsense that was permitted.

The cost is not tidiness. **A name harmless on one kind can be effectful on another**, and a flat list cannot
tell them apart. `select` is the case that forced the change: on a table facade it picks columns, on an
`<input>` it changes the page's text selection. Adding it for the first would have handed every auto-approved
survey the second.

The codebase had already invented the fix twice, ad hoc — `ANSWER_METHODS` and `ML_READONLY_METHODS` sit
outside the flat set precisely so `x.remove()` and `x.schema()` on a page object stay out of dialect. Scoping
generalises that, and those two become ordinary entries.

Three rules make it a mechanism rather than a lookup table:

- **`kindOf` defaults to DENY.** An unrecognised receiver gets no methods at all and never falls back to `"*"`.
- **`"*"` holds only what is harmless on EVERY receiver** — which is exactly the property that failed for
  `select` — so it stays as close to empty as the language allows (`then`, because the dialect applies a
  callback to a non-thenable; `toString`).
- **Kinds are decided structurally**, never by `instanceof` or a constructor name. The dialect can hold a value
  from an iframe's realm (`ml.queryAll` pierces them), and a page can name a class anything it likes. `Set` and
  `Map` are identified by borrowing their prototype's own `size` getter, which throws on anything that is not
  one — a brand no shape-copying can fake. So are `Date` (`Date.prototype.getTime`), a String object
  (`String.prototype.valueOf`), a RegExp (the `global` accessor) and an Array/Set/Map iterator (the intrinsic
  `next`, `iteratorPlace`). **Never by `Object.prototype.toString`**: a page answers that tag through a
  `Symbol.toStringTag` getter, which both picks the kind and RUNS (the red team's pin, #1381,
  `tests/readonly-exec.test.mjs` "a kind is decided by a BRAND").

Ownership stays a SEPARATE, orthogonal gate: the kind answers "is this name meaningful here", `owned` answers
"may I mutate THIS object". A `Set` reached off a page object is still a `Set`, and must still not be mutable.

### A token list keeps its kind

A DOMTokenList (`classList`, `relList`, `sandbox`, `part`, `<output>`'s `htmlFor`) has a numeric `length` and an `item`
method, the SHAPE `isDomCollection` copies into an Array on a member read. Until 2026-11-12 it was copied, and
`el.classList.contains('disabled')` threw "contains is not a function on this array": seven bench runs of the
disabled-controls task (deepseek-flash, gemini-flash) hit it. It is now its own kind, `tokenlist`, read live:
`contains`, `item`, `forEach`, `keys`, `values`, `entries` are callable, and `length`, `value`, an index, `for…of`, a
spread and `Array.from` read it. `add`, `remove`, `toggle`, `replace` and `supports` exist on it and are withheld, so
calling one is `NotInDialect` naming the kind; read as a value each is the inert `METHOD_REF`, and a write to `value`,
an index or `length` is refused as a write to any page object is. The survey's value and a printed one show a token
list as its tokens (`printable`), as the copy did, rather than `JSON.stringify`'s `{"0":"btn"}`.

The kind is decided by BRAND (`policy.ts` `tokenListBrand`): the interface's own `length` getter, borrowed and called on
the object, throws on anything without a DOMTokenList's internals, so a page object with its own `length`, `item` and
`contains`, one whose prototype was set to `DOMTokenList.prototype`, and one claiming the tag all stay out (a look-alike
stays a `collection`, whose allowlist has no `contains`). The getter is the one this module's realm had when it loaded,
never one read from the page's `window` during a survey. Loaded by the registered MAIN-world script at `document_start`,
that is before the page's scripts. Loaded late, by `injectPageScripts` (sw-presence.ts) into a page that already ran (a
page restored after a reload, a site approved while open, a run started on one), it is whatever `DOMTokenList` the page
left, and no pristine intrinsic survives a page that already ran: a page that replaced it can make its own objects read
as token lists, so their `contains`/`item` run with converted string arguments, and can break the survey (every object a
`tokenlist`, `document` included). Its `forEach` is then handed the evaluator's callback wrapper and can call it after
the survey: still under the step budget, still refusing a coercing argument and `ml.current`. That is accepted, not
defended, and red-team rows pin it. Without the replaced `DOMTokenList`, a page object shaped like a collection is not
handed anything: `memberValue` reads it as an Array. With it, the same shape is a `tokenlist` (`kindOf` answers before
the collection branch) and its `forEach` gets the wrapper as above. Only a realm with no `DOMTokenList` of its own (a
Node test holding a jsdom document) takes the document's. A platform object's brand check is realm-agnostic, so an
iframe's token list (reached through `queryAll`) passes as an element does. The evaluator holds the brand
(`Evaluator.isTokenList`) and hands it to `kindOf`, `methodAllowed` and `isDomCollection`. `contains` and `item` convert
their argument (`CONVERTS`), so a page object there is refused before its `toString` runs. `DOMStringList`
(`location.ancestorOrigins`) has the same shape and a `contains` too, and is left a collection: `location` is a denied
property, no other one is reachable from a survey, and as an Array it answers `includes`. Tests:
`tests/readonly-tokenlist.test.mjs`, the late injection in `tests/redteam-dialect-late-inject.test.mjs`, plus the
token-list rows in `tests/redteam-host-callbacks.test.mjs` and `tests/redteam-coerce-args.test.mjs`.

### A missing method is not a refusal

Two different "no"s share this gate, and confusing them costs a person's attention.

A method the receiver HAS but the dialect withholds — `input.select()`, `el.click()` — is a real capability.
Escalating is right: approving it is a decision someone can meaningfully make.

A method that DOES NOT EXIST cannot be fixed by any approval. The approved run throws the same `TypeError` a
moment later, having spent a human interrupt on a typo. So it fails immediately, as the runtime error it is,
and is reported to the model — which reads it and corrects itself, with nobody interrupted.

That distinction only works if the CALLER honours it too: `tryReadonly` used to catch every error and fall
through to the gate, so the evaluator's precision was thrown away one level up. `readonlyRefused` (approval.ts)
is the single predicate both loops ask, so the page path and the background path cannot drift on the question
of who gets interrupted.

The curated facades are exempt, and must be: on `ml`, a missing name is a deliberate withholding — the real
`window.ml` has `setModel` and `chat` — so absence there escalates rather than being reported as a typo.

**Ownership: what may be changed.** The `owned` set holds the containers the script created: literals, `new` instances,
and what an admitted method BUILT (`.map`, `.filter`, `Object.entries`, `JSON.parse`). Only those can be written: `o[k]
= v` needs an owned plain object or array, and the mutators (`push`, `sort`, `add`, `set`, `delete`, …) need an owned
receiver. **A result is marked the script's own only when the call is listed as one that builds a new container**
(`BUILDS` in `result-marks.ts`); every other call hands back something that already existed, or a primitive
(`KEEPS_MARK`, with the reason per name), and its result keeps the mark it had. So `rows.at(0).seen = 1` runs unasked
when `rows[0]` is the script's own literal and asks when it is not. Only the outer container is marked: an object inside
`JSON.parse`'s result asks, by `[0]` and by `.at(0)` alike. A listed builder whose result can be chosen by a callback,
of the script or of the page, is not a builder for that call: `JSON.parse` with a reviver returns whatever the reviver
did. Nor is one that hands back an argument: `new Object(o)` is `o` itself when `o` is an object. A test walks every
admitted method, `ml` member, constructor and bare root and fails for one in neither table or in both; at run time a
name in neither is not marked, so a write to its result asks (`tests/readonly-owned-result.test.mjs`). The limit: a page
that replaced a listed method on its own object (`list.slice = () => other`, or a regex's own `Symbol.split` or
`Symbol.match`) chooses what the call returns, and that object is marked. A page array whose
`constructor[Symbol.species]` is the page's does the same in `concat`, `filter`, `flat`, `flatMap`, `map` and `slice`:
each runs that constructor, and the array it answers with is marked. `Object.assign` is the one allowed static that
WRITES an argument, so its target meets the same rule as `o[k] = v` (owned, a plain object or array, not being
iterated). Until 2026-10-15 it did not: the method gate is scoped by RECEIVER (`Object`), never looked at the target,
and an auto-approved survey could assign into `document.body` (`innerHTML`) or into the host's own `Math`, `JSON` and
`Array`, which outlive the survey and which every later guard calls. Found by the red-team pass on the policy realm.

**What a name on the script's own object holds.** A written field and `Object.assign` follow one rule: a key the dialect
withholds asks, and a page's function arrives as a reference the script cannot call. A call that builds an object from
data gives it each name as a plain field: the prototype is not changed, a symbol name asks, and a page's function arrives
as a reference the script cannot call. A call that builds a list keeps its items as they are, and the script reads a
page's function among them as that same reference (`tests/readonly-fields.test.mjs`).

**What a call writes besides a container.** Two values change by being USED, so the same rule covers them: a script that
was not asked about uses only its own. A regex with the `g` or `y` flag keeps its place in `lastIndex`: as the receiver
of `test`/`exec`, or as the pattern of `match`, `replace` or `replaceAll`, one the script did not build asks. As the
pattern of `matchAll`, `split` or `search` it is free, because the first two work on a copy and `search` puts
`lastIndex` back. A literal and `new RegExp(re)` are the script's, and a regex with neither flag writes nothing and is
free. The flags are read by the intrinsic accessors, never the object's own. An iterator is used up by walking it: a
spread, `for…of`, destructuring, `Array.from`, the collection constructors, `Object.groupBy`, `Object.fromEntries`,
`Promise.all` and `Promise.allSettled` ask for one the script did not make, and a call that hands back an iterator it
did not build returns it as it is, never walked. An iterator the script made is walked once, as in JavaScript: a loop
left by `break` or `return` leaves the rest for the next walk, and `it.next()` answers. Its other methods ask (`it.map`,
`it.toArray`). Every walk of it goes by the intrinsic `next`, never the object's own (`taken`, `nextOf`). Printed,
returned or given to an `ml` member it is the list of what it has left, at any depth of what the script built
(`listed`). A later use goes on with that list, and asks once the script has written to the collection (`writesTo`); a
change the page itself makes to its own collection in between is not seen. Its place lives as long as the script does: a
script that runs again makes its iterators anew, and no name keeps one for the next `exec`. An array, a Set, a Map, a
string or a DOM list starts an iterator of its own at each walk and stays free. The remaining admitted methods write
nothing but an `owned` receiver, and `Object.assign` its target: a test calls each admitted method on and with a page's
array, Map, Set, Date, regex, iterator and object and compares them after (`tests/readonly-owned-result.test.mjs`). Two
limits. Any regex use, the script's own included, updates the legacy statics (`RegExp.$1`, `RegExp.lastMatch`) of the
realm the interpreter runs in. Awaiting a page's promise, or calling `then` on it, marks it handled, so a later
rejection of it raises no `unhandledrejection` event.

**A list handed to `ml.table` is read unasked only when it is the script's own all through.** `ownRecords` asks it of
the list, of each record and of each object held in a record, before the preflight walks the arguments and before
`ml.table` looks at the source. One part the script did not build is `Denied`, so the person is asked and none of that
part's properties is read. A copy of an outside list (`slice`, `map((x) => x)`, `concat`) is the script's list over
records that are not, so it asks too. `docs/spec/ML_TABLE.md`, "A JSON list of records".

**The `ml` facade.** A null-prototype object holding only `ML_READONLY_METHODS` (`getModel`, `config`, `models`,
`capabilities`, `ps`, `serverTools`, `queryAll`, `range`, `a11y`, `dereference`, `info`, `schema`, `settings`) bound
to the real API, plus four special members. A name is bound only where the host's `ml` has it: `settings` only in the
worker realm of a run the worker built (`docs/spec/MODEL_SETTINGS.md`, "`ml.settings()` in a read-only survey"). `ml.fetch` answers only from the cache of URLs a human already approved and throws on
a miss, so a new URL goes to approval. `ml.jsonPath` runs an RFC 9535 JSONPath over JSON data with its own parser,
never eval. `ml.answer` curates the run's answer set. `ml.embed` is the one live call, to the configured embedding
model, capped per survey (below, "ml.embed: the one live call").

**A member a run does not have.** `ml.answer` belongs to the `answer` tool, which is opt-in (`ml.agent({ answer:
true })`). `ML_MEMBER_TOOL` (`src/ml/ml-member-tools.ts`) maps each such member to its tool, and a run without the tool
gets the member nowhere: the host passes `hidden` to `evalReadonly`, which deletes it from the facade, and every read
of it (dotted, computed, destructured, optional) throws that run's reason as a runtime error. It is not a refusal,
since no approval would give the run a tool it was not built with. The page's `window.ml` getter throws the same
sentence during an approved exec (`currentHiddenMember`), and `agent_api_docs` serves the reference through
`withoutMembers`, which drops the member and every type only it reaches.

**Async.** `eval` is a generator: yielding a value asks the driver to await it. `runAsync` drives the top level and
directly called arrows, so `await` works there. `runSync` drives an arrow a host method calls (`.map`, `.filter`),
where there is nowhere to await, so an `await` inside a callback is out of dialect. A facade call that returns a
promise is awaited even without `await`.

**Errors.** `NotInDialect` and `Denied` are guard signals, not program errors: a dialect `try`/`catch`/`finally`
can never swallow one, so wrapping a refused operation in `try` does not make it run. Ordinary runtime errors (a
`TypeError` on a missing element, a `JSON.parse` failure) are catchable as usual.

## Halting

Two properties, kept apart on purpose. The bounds below, and the comment stating both properties, are in
`readonly-exec/limits.ts`.

**A. Every script halts within the budget.** This is a property of the language, and it is a proof for every program:
the step count is a natural number that every evaluated node and every iterated element spends, no script can read or
reset it, and the run ends when it is spent (ruling 104). It needs no restriction on loop forms, so `while` and `for (;;)` are in.

- Loops: `for…of`, `while`, `do…while`, `for (;;)`, and the callbacks host methods run over a collection. A `while` or a `for (;;)` holds nothing:
  its body may change what its test reads, which is what a counter is. `for…of` still holds its iterable for the
  loop's whole life, and a host call that is handed a callback holds its receiver (and `Array.from`'s source); a
  mutator or a property write on a held collection is `Denied`, so a `while` inside such a loop cannot grow it either.
- A `for (init; test; update)` in full. The head runs once, and each node in it spends a step. A turn is then: copy each name the
  head's `let` declares (one step a name), one step for the turn, the test, the body, the update. A turn therefore spends at least
  one step when every part is empty, whatever the test answers and however the body ends: a `continue` goes on to the copy and
  the update of the next turn, which spends its own. The number of turns is at most the steps left. Nothing the loop reads is
  fixed when it starts, so nothing else bounds it, and the names, the test and the update may all be written by the body. A
  turn's copy is a new frame that the next turn replaces, so a loop keeps at most the frames its own functions hold.
- A `switch` runs its cases forward once, so it adds no loop. A bit operator is one operation on two 32-bit numbers and spends a step like any
  node: nothing about halting changes.
- Calls nest at most `MAX_CALL_DEPTH` (256) deep. Recursion with two self-calls is a tree of 2^256 calls, so depth is no
  bound on cost: the step budget is.
- **A loop that cannot end is stopped before it runs** (`loopWithoutExit`, `read-script.ts`), as a `ResourceStop` of kind
  `loop` with one line of reason, an error and not a card, so nothing has to be rolled back (its text starts "Not run", the one stop that did not run anything). A loop is that when its test is CONSTANT-TRUE and its body has no
  exit. Constant-true is the whole definition: a literal that is truthy (`true`, a non-zero number, a non-empty string)
  or `!` of a falsy literal (`false`, `0`, `""`, `null`, `undefined`). Nothing cleverer is recognised (`-1`, `!!1`,
  `1 < 2`, a variable holding `true`): those loops are bounded by the budget instead. An exit is a `return` anywhere in
  the body, including inside a nested loop, but not inside a function or arrow, where it leaves that function; or a `break`
  that stands in this loop and not in one nested in it, whose own it would be. A `continue` is no exit: it goes on to the
  next turn. A `break` inside a `switch` leaves the `switch` and is no exit of the loop around it: `while (true) { switch (x) { case 1: break; } }` is
  stopped before it runs. The check is about what the
  source says: a `return` that can never be reached counts, and the budget bounds that loop.
- **A resource stop is an error the model reads, not an approval.** When the budget is spent, or a value passes a size
  cap, or calls nest too deep, the evaluator throws `ResourceStop` (`limits.ts`), which is NOT a `NotInDialect`: the
  callers that ask a person (`readonlyRefused`, the worker's `refused` outcome, the page leg's `null`) do not see it, so
  it is returned as the call's error result, with the line it stopped on. One class with a `kind`; each kind has its
  own text, naming the bound with its figure, saying what was kept (nothing the script computed, printed or added), and
  the way on. A script's `try`/`catch`/`finally` cannot swallow it. **A stop runs no `finally` body, whatever its
  kind:** a stop discards the cell, so nothing of the cell runs after it (the Try case skips the finalizer on a
  `ResourceStop`; before, only a `steps` stop kept it out, by its first node spending a step the budget no longer had,
  and a finalizer after a size stop ran, and could loop on until the budget). The same script stops at the same step with the same words. Only the step
  kinds may name `ml.sh` (`opts.shell`; the worker's survey passes the run's shell flag). Texts and sizes:
  `docs/spec/PROMPT_BUDGET.md`. A stop leaves nothing behind: the answer set is restored by the same checkpoint any
  failed attempt gets, the lines it printed are not in the error (the worker drops them from the live view, the page
  loop discards its sink), nothing is stored (a pointer read only reads, and the stored-cell count lives on the
  evaluator). What it cannot take back is what left the interpreter through a member judged on its own, a program
  `ml.sh` started or an `ml.embed` request; both are bounded and judged as always.
- **Waiting has a limit of its own** (`wait-clock.ts`). A waiting `await` spends no steps, so a survey waits at most
  `SURVEY_WAIT_MS` (two minutes) in all for values of its own, and then the call asks the person: `WaitedOut`, a
  `NotInDialect`, ends it as a Stop does ("Stopped by the run"). The time an `ml` call takes is not counted; a call that
  never answers holds the survey until the run's Stop. On a page the limit runs on the page's timers, which the page can
  slow or stop, so the bound there is the worker's: it waits for a survey it sent to the page no longer than
  `PAGE_SILENCE_CAP_MS` (four minutes, an `ml` call's time included), then the call asks the person and the page's
  interpreter is told to stop, which a page that blocks its thread does not hear. The content script between them waits ten
  seconds longer than that for a survey, on the worker's word that the call is one, and 120 s for any other call. A page-built run's own survey has the
  page's timers only: a page that stalls them holds the run it built itself, until Stop. The timer is the one the page
  script found as it loaded, which is before the page's own scripts unless it was put into a page already open.
  `tests/readonly-wait-limit.test.mjs`, `tests/readonly-wait-legs.test.mjs`.
- **Every resource refusal, and whether it asks.** An error is for a bound the script can work within by being smaller;
  an ask is for a decision that is not the script's to make.

| Bound | Limit | Outcome | Why |
| --- | --- | --- | --- |
| time waited for the script's own values (`WaitClock`) | `SURVEY_WAIT_MS` 120 s | asks | what it waits for may still come |
| steps spent (`tick`) | `STEP_BUDGET` 3,000,000 | error, `steps` | the work does not end; a person cannot make it end |
| a regex search priced over what is left (`regexCharge`) | what is left of the budget | error, `steps-left` | the same fuel, decided before the search runs |
| a walk over what is left (`expanded`) | `fuel * EXPANDED_PARTS_PER_STEP`, under `MAX_EXPANDED` | error, `steps-left` | the same fuel |
| a string (`sized`, `repeat`/`pad`/`join`, a replace, a pipe stage's output) | `MAX_STRING` 10,000,000 chars | error, `string` | a value too big for one step; smaller input or pieces fix it |
| an array, set or map (`sized`, `Array(n)`, `Array.from({ length })`, a table read) | `MAX_COLLECTION` 1,000,000 | error, `collection` | the same |
| a value walked by a host call or a coercion | `MAX_EXPANDED` 5,000,000 parts | error, `expanded` | the same |
| the strings of a walked value | `MAX_EXPANDED_CHARS` 100,000,000 | error, `expanded-chars` | the same |
| cells read from stored tables | `MAX_STORED_CELLS` 5,000,000 | error, `cells` | the same: read fewer rows or columns |
| call depth | `MAX_CALL_DEPTH` 256 | error, `depth` | recursion that deep is a loop in disguise |
| a loop with a constant-true test and no exit | static | error, `loop` | decided from the source; nothing ran |
| `ml.embed` caps | `EMBED_SURVEY_CALLS` 32, `EMBED_SURVEY_CHARS` 500,000, `EMBED_CALL_INPUTS` 512 | ASKS (`NotInDialect`) | another machine's work and a spending question: the person's to answer |
| a regex that could backtrack without end (`riskyRegex`, also a pipe's pattern) | the pattern's form | ASKS (`NotInDialect`, `Denied` for a pipe) | a judgement from the pattern's shape with false positives, so a person is the only appeal |
| every non-resource refusal (an effect, a name outside the dialect, a coercion that runs page code) | none | ASKS | the script wants something the dialect withholds |

- The same value can be an error of two kinds: an array sharing its parts is `expanded` at the real budget and
  `steps-left` under a small one, because the walk stops at whichever cap is lower.
- A MUTABLE BINDING does not change any of that. A counter cannot buy call depth, which is fixed by the source, and it
  cannot buy steps, which are spent by every turn.

A waiting `await` spends no steps: a promise that never settles, a page's among them, holds the survey until the run's
Stop (`tests/readonly-stop.test.mjs`). The worker waits for a survey it sent to the page no longer than
`PAGE_SILENCE_CAP_MS` (four minutes, `tests/page-reachable.test.mjs`), and then the call asks the person; the page's
interpreter is not told. A page-built run's own survey and the worker realm have no such cap.

On the page realm a replaced built-in can still loop outside the count (`docs/plan/repl/README.md`, ruling 102); that
is unchanged.

**B. Every script's cost is bounded.** This is a resource policy, not a language property. A script that halts can
still take hours: loops nested over large collections, an array doubled forty times.

The budget is a count of steps, not a time. What a whole budget is EXPECTED to take on the machine it was measured on
(M-series laptop, CPU time): about a second for a script's own code, and under ten seconds for any one operation of the
dialect called in a loop over a large value. That is an expectation the rates below are set to, not a guarantee: another
machine, a page's own objects and a mixture of values all move it. `tests/readonly-charges.test.mjs` holds every operation
in `tests/fixtures/dialect-ops.mjs` to it by its measured cost over the steps it is charged, and fails for a method,
constructor or root function that has neither a measured cost nor a stated reason. The measurement, before and after the
rates were set (2026-12-27): `notebooks/readonly/op-cost.ipynb`.

| Limit | Value | What it stops |
| --- | --- | --- |
| `STEP_BUDGET` | 3,000,000 steps | Every node evaluated and every element iterated costs one. About a second of main thread when a script's own code exhausts it (measured at 3.2M steps/s), and under ten for host calls (above); a filter-and-map survey over 20,000 table rows uses 207k. Deterministic. |
| `MAX_COLLECTION` | 1,000,000 | The largest array, `Set` or `Map` one step may produce, checked before `Array(n)`, `new Array(n)` and `Array.from({ length })` run and after every host call. One value may be larger: what `ml.vars.get` reads, a list inside it included. It is bounded by the 8 MiB of JSON one stored value may have (about 4 million elements) and charged by that size. |
| `MAX_STRING` | 10,000,000 chars | The longest string one step may produce: checked before `repeat`, `padStart`, `padEnd` and `join` (on a String object too: `new String(…)` and `ml.dereference`'s text are not primitives), and after `+`, templates and host calls. |
| `riskyRegex` | pattern check | A repeated group that contains a quantifier or an alternation (`(a+)+`, `(\w+\s?)*`, `(a\|a)+`) can backtrack exponentially inside one host call, where no budget reaches. An EXACT count (`{3}`, `{3,3}`) is not a quantifier inside the group: it repeats a fixed-width piece and opens no choice, so `(\d{3})+` (thousands separators) passes; an exact count OF a group with a choice in it multiplies the choices (`(a+){20}`, `(a\|ab){30}`) and is refused, and `{0,1}` is `?` and counts as one (it passed before 2026-10-24). The Python dialect's port (`risky_regex`, the fork's `Lib/restricted.py`) is a second implementation of the same rule, held to the same verdicts by the regex corpus in `tests/fixtures/dialect-vectors/halting.json` (each entry: pattern, flags, dialect, verdict, reason), which `tests/regex-cost.test.mjs` reads here and the fork's `Lib/test/test_restricted.py` reads there ([`PYTHON_DIALECT.md`](../spec/PYTHON_DIALECT.md), "one DEFINITION and one CORPUS"); a new shape gets an entry there, not a test of its own. The Python side also walks `re`'s own parse tree, for spellings only Python has (`{,n}`, verbose mode, conditional groups). Refused before it runs, for regex literals, `new RegExp`, string patterns given to `match`, `matchAll` and `search` (a String object's too), every RegExp a host call is handed as receiver or argument whoever built it (on the page realm a page value's property can be one), every pattern `ml.pipe`'s `grep`/`sed` stages are about to compile, and every `ml.jsonPath` `match()`/`search()` pattern. A pattern handed to `match`, `matchAll` or `search` that is neither a string nor a RegExp is refused: the host coerces it with its `toString`, and `s.match(["(a+)+$"])` or a `{ toString }` arrow ran an exponential pattern no check had read. |
| `REGEX_UNITS_PER_STEP` | 512 units | POLYNOMIAL backtracking needs only one quantifier: `/a+b/` on 100,000 `a`s took 3.7 s in one host call, a million minutes. So every search is priced before it runs, on its INPUT (`regex-cost.ts`): from one start, a sequence multiplies the ways each item can end into the work of what follows it, an alternation adds its branches, a lookaround is one way, and a quantifier can stop at as many counts as the LONGEST RUN of its unit in this input allows (one linear scan per unit, charged at the scan rate before it runs); a backreference compares at most the widest capture; starts are every position, or those where an unquantified first atom matches, or one (one per line with `m`) after a leading `^`. On prose `\w+` runs a word and the search is linear; on a run of a million `a`, `a+b` is quadratic and over the budget. Charged for `match`, `matchAll` (the whole iteration, when called), `search`, `replace`, `replaceAll` and `split` handed a RegExp or compiling a pattern, a RegExp's `test` and `exec`, each `ml.pipe` `grep`/`sed` stage over its lines, and each `ml.jsonPath` `match()`/`search()` test over its value; over what is left of the budget, the survey goes to the person. A counted repeat (`{m,n}`) is weighted three times, for V8's counter. Calibrated in `notebooks/readonly/regex-cost.ipynb` (worst-case shapes, counted repeats at 2 million characters, ordinary surveys, 133 random patterns): the slowest is 0.44 ns a unit, so 713 units a step would still hold a budget to about a second; 512 leaves 1.39x. Before it, `/a+b/` on 300,000 `a` ran 31 s in one survey; now it is refused in a millisecond. The exact-count shapes the 2026-10-24 loosening admits (`(\d{3})+`, `(\d{3}){k}`) are priced on the same bound and the charges are pinned in `tests/redteam-dialect-widenings.test.mjs`: `(\d{3})+` over 100,000 non-matching characters is 2,735 units (linear in the input), `(\d{3})+b` over 100,000 digits is 273M (over the budget; V8 4.0 s for one `.test()`). It also catches what `riskyRegex` cannot see: a large bounded count (`a{1,60000}b`), a chain of optionals (thirty `a?`, 2^30 paths on 30 characters), and two quantifiers over one run (`a*a*b`, cubic). A pipe or a `jsonPath` outside the dialect, which has no budget (a run's own `dereference`), is refused over `UNCHARGED_SEARCH_STEPS`, one budget's worth; a Python cell's `dereference` over the wire charges the cell's one budget instead, its pipe stages, an unpiped read of a stored text and the call's arguments alike ([`ML_WIRE.md`](../spec/ML_WIRE.md), "One budget a cell"). The Python dialect prices `re.search`/`re.findall` the same way: `regex_work` in the fork's `Lib/restricted.py`, the same bound walked over `re`'s own parse tree, charged to the cell's one budget by `_restricted.charge` after the shape checks and before the search (scans first; `re.compile` has no input and costs nothing). Its constants are measured for sre in Pyodide (`notebooks/python-dialect/regex-cost.ipynb`), not copied from V8: 8 units a step (the slowest search 6.29 ns a unit against the fastest step's 73.4 ns, 1.46x), and 64 units for each match a `findall` can return (sre's restart and result per match, at most 191 ns net in the bench). Both bounds are held to the same growth orders by `tests/fixtures/dialect-vectors/regex-cost.json`. |
| `replaceCharge` | sized before it runs | A `replace` or `replaceAll` is sized before it runs (`replaceCharge`, evaluator.ts, counted by `replace-size.ts`, which `sed` shares): the host sizes and allocates its result in one call, so the check after it came only once a string of up to V8's limit was in memory, and a result under `MAX_STRING` was charged as if it were the receiver. The worst case first (every match empty, every reference inserting the whole receiver) and, when that is over, match by match, each match taking away its length and adding the replacement with what each `$&`, `` $` ``, `$'`, `$n`, `$nn` and `$<name>` inserts there, exact, as the spec's GetSubstitution reads them (a second search, charged as the first). The count stops early only when what is BUILT so far, without the unmatched rest of the receiver, is over the limit: the running total with the rest in it can peak above the final length (16 `a` through `s/a/$'/g` peaked at 121 and built 120, so a limit of 120 was refused), and a stop on it refused a replace that fits. `sed` applies it per line, so `$'` and `` $` `` mean the rest or the start of the LINE, and the stage's pre-check is exact to the character (its post-check of the stage's output counts a newline after the last line, one more); a replacer arrow is counted as it returns, less its match; an object, array or builtin replacement is refused, since the host would run its `toString`; a `replaceAll` with a non-global RegExp is left to throw its own TypeError; over `MAX_STRING` the survey asks, under it the size is charged at `HOST_CHARS_PER_STEP`. Measured by its builder on main (#1010, Node 22): one `$'` replace reached 0.5 GB before the post-call check refused it, at 60,000 characters it was a `RangeError` instead of a question, and 300 under-limit replaces built 2.6 billion characters without asking; `repeat`, `padEnd` and `+` have no such gap, V8 returns those as ropes (300 of 9 million held at 0.05 GB). A `sed` stage with no `maxChars` (a tool's pipe, an `@tool:` pipe) is held to `MAX_STRING`. |
| `HOST_PRINT_CHARS_PER_STEP` | 16,384 chars | A string printed. Several in one call are joined, which copies them (about 0.7 ms for 14 million characters); one past the output ceiling is only counted. Far cheaper than a scan, so a survey that prints too much finishes and is told what was not kept, where the scan rate stopped it after 85 lines of 9 million characters. |
| `HOST_CHARS_PER_STEP`, `HOST_SCAN_CHARS_PER_STEP` | 64 / 256 chars | A step is a fair unit only if no step does unbounded work, and `s.toLowerCase()` on a 10-million-character string is one step of milliseconds: a loop of them ran for hours inside the budget. A string method that BUILDS (case mapping, `split`, `replace`, `match`, `pad*`, `concat`) is charged its receiver and string arguments at 64 a step; one that only SCANS, hashes or compares (`includes`, `indexOf`, `search`, `localeCompare`, `normalize`, `trim`) at 256, each measured per family (Node 22: `split` 88 a step, `toUpperCase` 133, `includes` 673). The scan rate also charges every place a long string is consumed without a call: a Set or Map key (`has`, `get`, `set`, `add`, `delete`), a computed property key, an operand of any operator but `+` (`==`, `<`, `-`, unary `-`/`+`; `===` only between equal lengths). `s + i` is O(1) to build (a rope) and is not charged; what flattens it is. |
| `FIXED_SLICE_FREE_CHARS` | 16,384 chars | A fixed-slice read (`charAt`, `charCodeAt`, `at`, `slice`, `substring`, `startsWith`, `endsWith`) is O(1) on a flat string and free on one this long or shorter. On a longer one it may flatten a rope first (`(s + i).charCodeAt(5)` on 8M characters, 0.17 ms a read), which the script cannot tell from a flat string, so it pays the scan rate on its receiver: an indexed loop over a longer text costs its length per read. |
| `HOST_SCAN_ELEMENTS_PER_STEP`, `HOST_COPY_ELEMENTS_PER_STEP` | 256 / 128 elements | The same for arrays. `indexOf`, `includes`, `lastIndexOf` are charged the receiver's length at 256 a step (measured 495 over strings); `reverse`, `fill`, `shift`, `unshift`, `splice`, every NEW array a host call returns (`slice`, `concat`, `split`, `map`, `ml.range`), the Array a DOM collection is copied into (`querySelectorAll`, `getElementsBy*`, `.children`; charged before the copy, which once came after the new-array charge and cost one step on any page), a destructured string, `Set` or `Map`, and a ONE-LEVEL read of an argument at 128 (measured `concat` 262 to 390), except where the next row says otherwise. `Array(n)` and `new Array(n)` are charged n, and a rest pattern (`[a, ...b]`) what it copies. A one-level reader is `Object.keys`/`values`/`entries`/`assign`, `Array.from`/`of`, `concat`, `Promise.all`/`allSettled`, and `new Set`/`Map`/`WeakSet`/`WeakMap`/`Array`/`Object`: each reads its argument's top level and coerces nothing found there, so a shared-part array inside costs nothing until something expands it, where it is walked; it is charged that top level, and the strings at that level (which a Set hashes). `Object.fromEntries` is not one: it coerces every key, and is walked. A Map, Set or Array ITERATOR a host call returns is materialised into an array, charged, since a walk cannot see through an iterator. |
| `HOST_HASH_ELEMENTS_PER_STEP`, `HOST_NAMED_ELEMENTS_PER_STEP` | 32 / 8 elements | One-level reads that do more for each element than copy it. Hashed into a collection, or read out of a Map as pairs (`new Set(x)`, `new Map(x)`, `Array.from(map)`), or a cell of a table that `copy`, `records`, `select` or `col` builds anew (a row that takes no cell counts as one): 32. A table's `head` shares its rows and pays the copy rate. Read by NAME, or given an object each (`Object.keys`, `values` and `entries` of a value of any kind, counted by the names it has: a text's or a typed array's indexes, the names put on a Set or a Date; `entries()` of an array, Set or Map, `Promise.all`, `Promise.allSettled`, a Set built from a Map): 8; `Object.assign`, `values`, `entries` and `allSettled` do two such things for each, so 4. An object a call keeps whole (`Array.of(o)`) is one element. Priced as copies until 2026-12-27, when a whole budget of `Object.assign` over 100,000 string keys took minutes. A string one of these takes apart counts a character an element, and a String object counts like the string it holds. An array-like's `length` (`Array.from({ length: n })`) is judged as a number or text before the host builds anything; one that is an object is refused. |
| `MAX_EXPANDED`, `EXPANDED_PARTS_PER_STEP`, `MAX_EXPANDED_CHARS` | 5,000,000 parts, 16 a step; 100,000,000 chars | An array that SHARES its parts expands to far more than it holds: forty lines of `d = [d, d]` are 2^40 leaves, and `String(d)` at depth 24 took 3 s in one host call, doubling per level. So whatever is about to expand a value walks it first, counting a part (and a string's characters) each time a walk would visit it, charges it, and refuses it past either cap: the arguments of a host call that may coerce or walk them (every call but a store, `push`, `set`, `add`, an array's identity comparison, a one-level reader, a printed string (charged at `HOST_PRINT_CHARS_PER_STEP`), and the two `ml` members that read their arguments as data and charge their own work, `pipe` and `jsonPath`; every other `ml` member's arguments are walked, since `range` does `Number(a)`, `dereference` `String(ref)`, `schema` walks its value, and the answer facade's `add` does `String(x)`), the receiver of `join`, `toString`, a default `sort`, `flat` and `flatMap`, every coercion of an object (`+`, `<`, `-`, unary `-`/`+`, a template, a computed key, a callable root, a coercing constructor), what a script arrow RETURNS to a host call that coerces it (a `sort` comparator, a `replace`/`replaceAll` replacer, a `JSON.stringify` replacer), and the value the survey returns, which every caller serialises outside any budget. An object's members count twice in the charge, since each is read by its name. The walk enters arrays, plain objects, and a Map's keys and values or a Set's members, and for a host call counts a typed array's elements (a RETURNED one's elements are a single part: it is serialised once, after the script has ended); it reads an object's members as data, never running a getter, an array's elements directly (an index getter on a page array runs: a descriptor a read costs 35 ns an element against the walk's 20 a part, and the page leg runs the page's code anyway), and does not follow a cycle. Where the value is about to be written as JSON (`JSON.stringify`, the console, the returned value), every kind of object is entered by its own names, a Number, Boolean or BigInt object is its primitive, the walk ends where `JSON.stringify` throws on a cycle, and an indentation is charged for each line at its depth. Text the walk could not count is charged once it is written: a number's digits, and what only the page's code can answer (a getter, a `toJSON` it inherits or carries on an object that is neither an array nor plain, or on a function). A value in which the walk met a cycle is written with a replacer that changes nothing, as the console and the returned value always are, so the work stays proportional to what was charged; where the script gives a replacer of its own the walk goes on past a cycle, since the replacer may leave it out. An array or a plain object carrying its own function-valued `toJSON` is refused when walked, since a script can write one there: `JSON.stringify` would call it, in the dialect or in the caller's serialisation of the result, and what it returns is never walked. |
| `PIPE_CHARS_PER_STEP` | 64 chars | `ml.pipe` is one host call doing work proportional to its input, which the step count never sees: a pipe inside a `.map` would cost one step per call. So each stage is charged its input and its output at this rate. Calibrated on the slowest stage (`sort`, ~200M chars/s) so a budget spent on pipes is about a second, like everything else. |
| `ml.jsonPath` | 1 step per node | One query is one host call whose work the step count never sees, and `$..[?@..x]` is quadratic in depth. Every node a descent visits, every member a selector or filter reads, every step of a `==` comparison and every key of a printed Normalized Path is charged to `STEP_BUDGET`. Each `match()`/`search()` pattern passes `riskyRegex` after translation from I-Regexp, and each test is priced on its value (`REGEX_UNITS_PER_STEP`); `match()` is anchored, so it starts once. Only a sanitized `{ paths }` is forwarded. Data is read as DATA: a getter (on a member or an array index), a `Map` or a DOM node is an error, not a walk, and a cycle under `..` is an error (`tests/readonly-jsonpath.test.mjs`). A RESULT whose matches nest inside each other is large: `$..*` returned bare over JSON of about 500,000 nodes at depth 10 expands past `MAX_EXPANDED` and the survey is refused when it returns or prints it; `.length` or a projection of the matches answers (a 5,000-item, 45,000-match query returns fine). |
| `EMBED_SURVEY_CHARS`, `EMBED_SURVEY_CALLS`, `EMBED_CALL_INPUTS` | 500,000 chars, 32 calls; 512 strings a call | `ml.embed` is a round trip to the embedding server, whose time the step budget cannot see: the steps measure the interpreter, about a second, and charged in steps a survey could embed about five pages. So the server's work has caps of its own, per survey, checked before each call, and the interpreter's own work (the inputs scanned) is charged at `HOST_SCAN_CHARS_PER_STEP`. Measured in `notebooks/readonly/embed-cost.ipynb` (CPU placement, as the default config sends it): `embeddinggemma:300m` embeds about 23,000 characters a second, so the character cap is about 27 s of it, 250 pages of 2,000 characters; `qwen3-embedding:0.6b` is about four times slower, 87 s. The cap is in characters, not seconds, so the wall time scales with the model a person picked, and Stop halts the survey at its await. One call alone is 120 to 450 ms, mostly the round trip, which the call cap bounds; batching is the answer to it. `dot` and `rank` on an embedding are charged their dimensions (times the candidates, plus the sort) at `HOST_SCAN_ELEMENTS_PER_STEP`. |
| `OUTPUT_CEILING` | 32,000,000 chars | The console output one survey KEEPS (output-clip.ts, shared with every tool). `MAX_STRING` bounds one string, not how many are printed: 200 prints of a 9 MB string were 1.8 GB held and then `Invalid string length` when joined. Past it a line is counted, not kept and not streamed. |

Going over any limit throws `NotInDialect`, so the script goes to the human, who sees the code. The exception is
`OUTPUT_CEILING`: printing too much is not a reason to ask anyone, so the survey answers, and the model is told after
its clip what was not kept and to print less.

**`ml.pipe` is the one host call that can GROW its input by more than a constant factor**, so `MAX_STRING` alone does
not bound it: that check runs after a host call returns, and there the allocation already happened. Two stages are
refused BEFORE they build: `sed` (a copy of the replacement per match, and a match per character with `g`; a `$&`
counts as a whole line) and the JSON stages that pretty-print (`.path`, `values`), which are quadratic in nesting
depth: `"[".repeat(3000) + "]".repeat(3000)`, 6,000 characters, re-emitted through `.` as 18,000,000 in one call
(measured), bounded by an iterative walk since the recursive one overflows the stack at the same depth stringify
does. Every other stage's output is checked after it runs, which catches the linear growers (`grep -on .` is four
times its input). The pipe's SOURCE is unwrapped by the dialect from own DATA properties, never by the host, so a
getter on a page object never runs, and a third argument from the script is never forwarded, so it cannot pass limits
of its own (`tests/readonly-pipe.test.mjs`).

**How it was lost once.** Recursion has been possible since the first version (2026-07-20), bounded only by a
5000-deep guard the JS stack overflowed before reaching, and exponential when a function called itself twice.
`for…of` arrived on 2026-08-29 with the argument that nothing could grow an iterable. The next day, writes to
script-owned objects and `Set`/`Map` mutators arrived, and `for (const x of a) a.push(x)` ran forever: an extension
invalidated an argument made for an earlier one, and nothing re-checked it. Regex literals (also 2026-08-29) brought
catastrophic backtracking, and making `ml.answer` free (2026-09-01) broke "a failed attempt leaves nothing behind".
All four are fixed, and each has tests that fail on the old code.

It was lost a second way, found on 2026-10-14 by a review from outside the codebase (`tests/readonly-soundness.test.mjs`).
The budget priced every step as one unit of work, and four routes made one step cost minutes or more: a String OBJECT
skipped the size and pattern checks (they asked `typeof obj === "string"`), so `ml.dereference(…).match("(a+)+$")`
hung the WORKER; a RegExp the script did not build (a page value's property) skipped the pattern check; an array that
shares its parts expanded exponentially inside `JSON.stringify`, `flat`, `join`, any coercion, and the caller's own
serialisation of the result; and a loop of O(n) host calls on a 10-million-character string or a million-element array
ran for hours at a few steps an iteration. The last two are the cost rows above. A second review of the change found the guard walked what went INTO a host call
but not what a script arrow returned to one, what an `ml` member was handed, or what a Map or Set held, and that the
first rates (one, calibrated on the slowest work) refused ordinary surveys at a few percent of the intended time; the
rows above are the result.

A third, on 2026-10-22: polynomial backtracking had been a known gap since the first review (one quantifier, quadratic,
unseen by `riskyRegex`), and closing it found that `riskyRegex` itself read only a STRING pattern, so an array pattern
ran an exponential one. The `REGEX_UNITS_PER_STEP` row and the `riskyRegex` row's last sentence; the HALTING vectors
in `tests/fixtures/dialect-vectors/halting.json` and `tests/regex-cost.test.mjs`.

A fourth, on 2026-10-23, from the red team's review of that fix: a `replace` whose replacement names `$'` or `` $` `` builds
output quadratic in its input while only the input and the search were charged, and the size check ran after the host had
built the string. The `replaceCharge` row; its vectors beside the regex ones in `halting.json` (#1010).

### Stopped by the run

Halting bounds how long a survey CAN run; Stop is the person saying it should not run any longer. A survey that prints
through `await ml.ps()` thirty times is in budget and takes as long as the page takes, and before this the run's Stop
waited for it: the loop checked its signal only between steps, and a delegated call has no abort of its own, so Stop
took effect 50 seconds later, when the survey ended on its own.

Two parts, either of which alone would leave the other half of the bug:

- **The loop does not wait** (agent-loop.ts `orStopped`). Every tool call, the read-only try and an approved run alike,
  is raced against the run's signal. On abort the step ends with a result saying so (an exec survey "was stopped";
  any other call "may not have stopped", since an approved exec is the page's own JavaScript and nothing can halt it),
  the rest of that message's calls answer `cancelled` without running, and the run ends. No pointer is minted for a
  stopped call, and its stream fan is closed, so a line or a discard arriving after the step's DONE changes nothing.
  A call the Stop reached before it was answered neither runs nor asks for approval.
- **The interpreter halts** (`runAsync`'s `stop`, `evalReadonly`'s `signal`). Once the signal aborts, the driver never
  resumes the generator again, and an await in progress rejects at once. A value a script returns is waited for under
  Stop as an awaited one is (`tests/stopped-call-return.test.mjs`). It throws `Stopped`, a `NotInDialect`, so
  the checkpoint is restored and every caller reads it as a refusal. It is not thrown INTO the script: the `Try` case
  runs a finalizer after a guard error and a finalizer can await and print, so a stop delivered as a throw would let
  `finally { … }` carry on. Checking at awaits is enough: a cancel message can only arrive between tasks, and a
  synchronous stretch is bounded by the step budget to about a second.

Each realm gets the signal its own way: a page-built run passes its own; the worker realm gets the run's controller; a
survey the worker sent to the page is told by `CANCEL_TOOL_IN_PAGE` → content.ts → the `PAGE_TOOL_CANCEL` window
message → `stopSurvey(runId)` (run-delegation.ts). Past the silence cap the same message names one survey (`survey`, an id
the worker gives each) and ends that one alone: nobody stopped the run, whose next calls and approved exec go on. That last message is one the PAGE can post too. All a forged one does
is refuse the page's own survey, which on a run that was not stopped reaches the approval gate: a gap that asks the
person, never one that runs. Tests: `tests/readonly-stop.test.mjs` (the escapes through `try`, `finally`, an async
IIFE and `.then`; the checkpoint; each realm; the loop) and `tests/e2e/cancel-states.spec.mjs` (Stop in each state a
run streams through, in the real extension).

### What a cell spent, for its recorded facts

A caller can hand `evalReadonly` a meter (`meter`, `newCellMeter()`), and the worker does for every survey it evaluates
(`sw-readonly.ts`), for the cell's recorded facts (docs/spec/CELL_FACTS.md). The meter decides nothing: only `tick`
writes it, nothing reads it back, and a test runs the same script with and without one.

- **Every step is charged to exactly one place.** `tick` adds each step either to the host call in progress
  (`chargeTo`, a row per function: `array.map`, `Math.max`, `ml.fetch`, a root's own name like `Number`) or to the
  cell's own count. A host call's row is charged from its preflight to its result's copy; a callback it runs switches
  back to the cell's own count for as long as the callback runs, so `map` is charged the same whatever its callback
  does. So `own` plus every row's `charged` is the step meter's count, and `cell-facts.test.mjs` asserts it.
- **`ml` members are counted on the wire too** (`ml.sh` members as `sh.<name>`, `ml.tasks.tail` as `tasks.tail`), the same names the Python wire counts.
- **The step meter at the end** (`steps: { used, budget }`) is written in `evalReadonly`'s `finally`, so a refused or
  thrown survey has it too.
- **A refusal says what it refused as fields, never as text**: `NotInDialect` and `Denied` take `{ name, budget }`
  (`limits.ts`). `budget` marks a step budget or size cap tripping, with the cap's constant as the name
  (`STEP_BUDGET`, `MAX_STRING`, `MAX_EXPANDED`); a refused construct or member names itself (`for`, `in`, `click`,
  `ml.sh.run`). A throw site that does not know a name gives none, and the facts then carry the kind alone. `while`
  is no keyword here: it reaches the evaluator as a name nothing declares and is refused as `Denied`.

## ml.embed: the one live call

Added 2026-10-29 (Shane's ruling, "add ml.embed to the read-only dialect"), so a survey can map where a long text talks
about something, embed its pages and rank them against a query, without a prompt; with the page numbers kept, the
pages it finds are the ones a later call reads or looks at (`docs/spec/FILE_ATTACHMENTS.md`, slice 3, "What composes
from these"). Everything else in the dialect reads what is already there. This calls a model, so it is held to more:

- **Only the configured model.** Any second argument (`{ model }`, or anything else) is `Denied`, and the host is handed
  one argument. The worker resolves the model from the config, as it does for every `ml.embed`.
- **Inputs read as data** (policy.ts `mlFacade`; `embed` is in evaluator.ts `DATA_MEMBERS`): a string, a String object,
  or an array of them, copied out of own indexed DATA properties, so a getter on a page array never runs, and the host
  gets a fresh array of the copies, never the script's own. Anything else is a `TypeError` a survey can catch.
- **Caps on the server's work, per survey**, before each call (the `EMBED_*` row under Halting). Past one, the survey
  goes to the person, who sees the code.
- **The result is an `embedding` receiver kind**, told by brand (`isEmbedding`: membership of a WeakSet that only
  `Embedding.from` adds to, as `asTable` grants the table kind), so a page object shaped like one gets no methods. Its
  methods are `dot` and `rank`; both take only real embeddings, `rank` an array of plain `{ key, embedding }` whose two
  members are own data properties, checked before the host reads them, and both are charged their dimensions. `values`
  is frozen.
- **A page member.** In the worker it is absent whatever the host has, so a worker survey defers to the page, and the
  Python wire's facade (sw-ml-wire.ts), which has no meter, never gets it: a facade with no meter has no `embed`.

Tests: `tests/readonly-embed.test.mjs`; the red team's pass, `tests/redteam-embed.test.mjs`.

## Working on fetched tables

A survey can read a table the run already fetched, and this needed no extension to the dialect — which is the
point worth recording. A `TableLike` (see `docs/dev/wire-and-fetch.md`) is plain arrays, strings and numbers,
so the existing read mediation already traverses it:

```js
const t = ml.fetch("https://example.com/sales.csv").table;   // cache-only here: no egress, no prompt
const r = t.columns.indexOf("region");
return t.rows.filter(row => row[r] === "west").length;
```

`@tool:<id>.table` reads the same object out of a pointer. Neither needs `await`: the evaluator awaits a host
read before the value is used, and in a full `exec` the pointers are pre-resolved before the script runs.

Two properties are worth stating because they are what make it safe rather than merely convenient. **The table
is not the script's**, so it is READ-ONLY under the ownership rule: `rows.push(...)`, `rows.sort()`, assigning
into a cell and deleting a dtype are all refused, and a survey cannot edit the evidence a later step or the
export reads back. Copy it (`rows.slice()`) to build on it. **The work is bounded by the table**: a traversal
runs over a row count fixed before it starts, and since nothing can mutate the pointer's array there is no way
to grow a collection while iterating it — the halting argument the collection types needed, inherited rather
than re-made. Both have tests; a new kind of value flowing through an existing surface gets the contract
re-checked even when no construct was added.

`ml.table(src, { raw, delimiter, header })` (`ml-table.ts`, docs/spec/ML_TABLE.md) reads a WHOLE table by source: a
selector or `current`, a URL in the page's fetch cache, a fetch result (by its URL alone), `@tool:<id>` or a table
value. The facade resolves the source ONCE through the host's `_tableSurvey` and reads that resolution, so the one
source rule judges every caller and a source the page shapes (an accessor that answers differently on each read) is
the same kind to the ask and the read: a page table, a pointer or a cached URL is free; a Sheet or an unfetched URL is refused and goes to the person (the run's
approved-Sheets store is not readable from the facade yet, so a Sheet always asks here); a `/files/` path, a clipped
fetch body and a preview are errors. The host gets a fresh copy of the three options, never the script's object. In
the worker the member raises `NeedsPage`. Nothing is copied (ruling 89, ML_TABLE.md "Ownership"): a table something
else still holds (a pointer's, the fetch cache's) is FROZEN at every level and marked in `table-brand.ts`, so `own()`
never makes it script-owned and `refuseWrite` refuses a write to any part of it with "This table is read-only; call
.copy() for one you can edit"; a table read for this call alone (a page table, a Sheet, a parse with options) and a
`t.copy()` are branded editable and owned down to their rows. Any other facade is owned only at its top, because its
rows may be shared (`head` shares its parent's). `copy` is a table method, sized by the rows in hand, never the stored
file. Tests: `tests/readonly-ml-table.test.mjs`.

### The table facade: a receiver kind of its own

Every table a caller receives is a FACADE (`asTable`, table-data.ts; the `Table` type in contract.ts): the data
above, plus `col(name)`, `select(names)`, `records()` and `head(n)`, and a Proxy that THROWS on any other key
instead of answering `undefined` — `t.revenue` or `t[["a","b"]]` gets a message naming `t.col("revenue")` or
`t.select([...])`. That one did need the dialect, as the `table` kind in `BY_KIND`:

- **Recognised by BRAND, never by shape.** `table-brand.ts` holds a WeakSet that only `asTable` adds to, and
  `kindOf` checks it before anything structural. A shape test would trip the facade's own throw, and a
  property or `Symbol.for` brand could be copied by a page onto an `<input>` — whose `select()` is the
  page-mutating method this whole scoping exists to keep out. A spread copy of a facade is a plain object, and
  gets nothing.
- **The facade is ruled out before structural probes.** `isDomCollection` reads `.length` and `.item`; on a
  facade that throws. Any new structural probe over arbitrary values must check `isTable` first.
- **A pandas reach is a RUNTIME error**, reported to the model and catchable in-dialect: no approval can make
  `t.revenue` exist.
- **Cost is checked BEFORE the call** (`preflight`): `records()`, `select()` and `head()` build rows × width in
  one host call, which the step budget never sees, so over `MAX_COLLECTION` cells they are refused (→
  approval). None of the four takes a callback, so none can grow what it walks or recurse; size is the whole
  halting argument.
- **Nothing reaches the source.** Results are fresh (owned by the script, so `col(...).sort()` is fine); `head`
  and `select` copy the column list and keep the SOURCE's dtypes rather than re-measuring a prefix; the facade
  refuses set, delete and defineProperty; the source's own arrays are not owned, so the ownership gate refuses
  mutating them through any path.
- **A prefix stays a prefix.** `head(n)` counts only its rows, except over a truncated table holding fewer than
  `n`, where it is still missing rows and keeps `truncated`.

Tests: the `table facade` block at the end of `tests/readonly-exec.test.mjs` (use, forgery, escapes, mutation
through every path, the pre-call size check with its timing, a failed survey leaving the table intact).

### A stored table: the same kind, reads that are requests

A pointer's table whose whole value is in the value store (POINTER_VALUES slice 7) is the same `table` receiver
with the same four methods, but `col` and `records` read EVERY row through a reader bound to the run, and return
promises. `select` and a `head` past the preview are views over the rows in hand that read nothing; their own `col`
and `records` read the view's columns and rows (`docs/spec/ML_TABLE.md`, "Views of a stored table in JS"). No construct
was added, and the contract was re-checked for the new value:

- **Awaited like `ml` calls.** A call on a stored facade (`isStoredTable`, a second brand granted only by `asTable`)
  that returns a promise is yielded to the driver, so a survey writes `t.col("x").length` with no `await`. Inside
  a `.map` callback there is nowhere to await, so the read falls out of dialect rather than leaking a promise into
  the data.
- **Sized by `shape`, before the request.** The preflight measures a stored table's `col` and `records` by `shape[0]`,
  not by the preview in `rows`, so a column of a two-million-row table is refused (→ approval) without being fetched.
  A view's `shape` is its own (a head's `n`, a select's width), so its reads are charged for what they return; `select`
  and `head` themselves build only the rows in hand and are charged for those.
- **Bounded in total.** Each read is one host call doing work proportional to the table, which the step budget
  never sees, so reads across one script are capped at `MAX_STORED_CELLS` (5M). A loop of under-cap reads stops
  there.
- **The reader is unreachable.** It is a closure inside the facade: not a property, not extractable as a method
  (the METHOD_REF rules apply to `col` as to any method), and the returned promise leads nowhere (`.then` is not a
  callable in dialect).
- **Nothing is left behind.** A read only fetches, and the column handed back is a fresh array owned by the script.

Tests: the `stored table` block in `tests/readonly-exec.test.mjs`.

## Where it is called

- **Page-hosted runs**: `tryReadonly` in `ml-agent-run.ts` expands pointers, binds the run's resolver, calls
  `evalReadonly`, and returns the result as the tool's; on any throw it returns null and the loop goes to the
  approval gate.
- **Background-hosted runs**: `tryReadonly` in `sw-run-host.ts` evaluates the survey in the WORKER first
  (`sw-readonly.ts`, with the `ml` of `worker-readonly-ml.ts`, which reads the run's pointers in-process). Only one
  that reaches for the page is sent there, to `readonlyTry` in `run-delegation.ts`, which REFUSES every pointer read:
  a survey needing both the page and the run's pointers goes to the approval gate. Each decision is an execution-log
  record, subsystem `routing`: `readonly-worker` (`no-page-reads`, `out-of-dialect`, `world-isolated` for a
  survey whose exec would run isolated, by its `world` or the default world, or `script-isolated` for one whose
  SCRIPT names `ml.current`, `ml.tasks`, `ml.vars`, `ml.dynamicTools` (function surface on) or a pointer, or names `ml.sh` and reaches past the worker's dialect before any call (`surveyMayEnterPage`);
  neither ever goes to the page's leg) or
  `readonly-page` (`reads-page`, `refused-in-page`, or `page-silent` when the page did not answer in time). The step's In is drawn in the worker too (`execIn`), so a survey the
  worker answers never sends its script to the page.
- **With no tab** (TABLESS_RUN.md, "As built, part 7"; JS_SANDBOX.md), nothing goes to the page's leg. A script that
  reaches for the page, names a world or throws reads C2 before any gate (`noTabExecNoPage`, no-tab.ts). One outside the
  dialect goes to the gate, and approved runs in the JS sandbox (`noTabExec`, sw-run-host.ts). With `autoApproveReadonly`
  off every such `exec` asks first, and the survey classifies it once, after the approval.
- **After approval**: the real `exec` tool (`tools.ts`) expands pointers, resolves them, and runs the code with
  `eval`, or through CDP on a page whose CSP forbids `eval`.
- **The Run state panel's watches** (`sw-run-state.ts`, `state-watch.ts`): a watch that is not JSONPath is a dialect
  expression, evaluated in the worker realm with `ml.current` the live snapshot and one more root, `inspector`, bound
  through `evalReadonly`'s `globals` (the panel's tree of the run's other state). `globals` is plain data, COPIED;
  a name the environment already has (`document`, `ml`, `Math`…) or a denied one is not bound, and a function cannot be
  (the copy refuses it). The dialect already refuses a write to anything the script did not build, so the copy is a
  second wall. A watch runs on a smaller budget (`WATCH_STEPS`), since the panel re-reads every watch every two seconds.
  Its adversarial, halting and failure tests are `tests/readonly-globals.test.mjs`.
- **The Run state panel's console** (`evalConsole`, `state-watch.ts`; DUMP_RUN_STATE's `console` field): the same
  bindings as a watch, as a whole program (statements, `for…of`, `console.log`) run ONCE when the person presses Enter,
  so it gets ten watches' budget (`CONSOLE_STEPS`) and up to `MAX_CONSOLE_CHARS`. Lines printed before a throw are kept
  (collected through `onLog`). It adds no construct, so its tests are about what it can NOT do (write, reach the page,
  fetch, outrun its budget): `tests/state-watch.test.mjs`, "the console".

Both read-only callers format through ONE function, `formatReadonlyExec` (approval.ts), which returns the model's
string (`console:` then `value:`, clipped at 500) AND the UI's `exec-out` descriptor — console and value as their
own sections, `seen` at the model's cut — so an auto-approved survey renders like an approved `exec` instead of as
one raw blob. A script error already had one. An element result is the exception: it keeps the hoverable
element list.

### It streams, and a refused try takes its lines back

On a streaming run (`stream: true`) a survey's console lines stream live, as an approved `exec`'s do. The loop hands
`tryReadonly` the call's live sink (`LiveOutput`, agent-loop.ts), and `evalReadonly` calls `opts.onLog` with each
line as it prints: the SAME string it pushes to `logs`, through the print boundary, so what streams is what the model
will be given, abridged rows included. Each host carries it to the sink: the page-hosted path directly, the
background-hosted path through `PAGE_TOOL_STREAM` and `delegateStreams` like any delegated tool, the worker realm
through `WorkerReadonlyDeps.live`. Lines carry produced-at marks, so a streamed survey has a timestamp gutter; one
that did not stream has none.

A try can be refused PART WAY through, at run time, after lines have printed. Those are output from a run that did
not happen, and the dialect's promise is that a refusal leaves nothing behind. So when `tryReadonly` returns null the
loop calls the sink's `discard()`, before the gate opens: it cancels a pending throttled emit, empties the fan, and,
if anything had been shown, emits an empty `streamOutput`, which the reducer reads as "nothing streamed". The
approved run, if any, streams into the same sink from empty. The background host drops its `delegateStreams` entry
before returning, so a chunk still in flight from the refused try finds no sink instead of landing after the
discard. The worker realm discards on `needs-page` too, since the page's retry prints the same lines again.

Holding the lines until the try is known to be in dialect was the alternative, and it defeats the point: refusal is
decided at run time, so nothing could stream until the survey had finished. Tests: `tests/readonly-stream.test.mjs`
and `tests/e2e/readonly-stream.spec.mjs`.

## Two realms: the page, and the worker

A delegated survey used to be evaluated only in the page's main world, so anything it read about the RUN (another
origin's content, the system prompt, a `@tool:` value) landed in a realm a hostile page controls, and a read-only
survey AUTO-APPROVES, so a prompt-injected one would hand it over with no human asked. `evalReadonly` now takes a
`realm`, and the two have DISJOINT capabilities:

| realm | has | has not |
| --- | --- | --- |
| `page` (default) | `document`, `getComputedStyle`, `ml.queryAll`/`a11y`/`fetch` (cached)/`answer` | the run's context: `ml.current` is a REFUSAL, not `undefined` |
| `worker` (`sw-readonly.ts`) | `ml.current`, and whatever read-only `ml` the host hands in, `fetch` included (cache-only, over the run's own `fetch_url` reads) | the page: every route to it raises `NeedsPage` |
| `policy` (`evalPolicy`) | `c`, the call's facts, and the pure builtins | `ml`, the DOM, `console`, the host's clock (its `Date` is its own: the judgement's instant, UTC only), `Promise`; `==` and `!=`; a field `c` does not have. See [The policy realm](#the-policy-realm) |

Three realms are built (the table above). Two more are PROPOSED, neither built: the artifact realm, for an artifact's
scripts (`docs/spec/ARTIFACTS.md`), and the view realm (2026-12-03), for a provenance template's expressions, modelled
on the policy realm with a frozen `data` as its one binding (`docs/spec/PROVENANCE_TEMPLATES.md`, "The evaluator").

The host tries the worker first and delegates to the page on `NeedsPage`. A survey needing both trips in the worker
and is refused on the page, so it reaches the human in either order. Nothing lexical decides it: an alias
(`const m = ml; m.current`) cannot add a capability a realm does not have, which a scan for member names could not
promise.

- **The worker's `ml` is an ALLOW list.** Built by leaving out what reads the page, and reaching ANY member it does
  not carry (by a read, a call or a destructuring) raises `NeedsPage`, so a page-reading member added later costs an
  extra hop and never a hole. The page roots `document` and `getComputedStyle` are getters that raise it.
- **`ml.fetch` is cache-only in both realms, each over its own cache.** In the worker a miss, or any mode the cache does
  not hold, raises `NeedsPage`: the page's cache (an approved exec's inline fetch) or its live document may answer it.
  On the page a miss is a refusal. Both caches hold frozen copies, so a survey that writes to a re-read result gets a
  `TypeError` and the next re-read is unchanged. `credentials` is read by the rule every fetch uses
  (`src/fetch-credentials.ts`): `false`, `"omit"`, `null` or absent reads the cache, and any other value counts as the
  person's own session, which no cache holds.
- **`NeedsPage` subclasses `NotInDialect`**, so it inherits every refusal guarantee for free: `try/catch` re-raises it,
  the evaluator rolls back on it, and a caller that does not know the class reads it as a refusal and asks the human.
- **On the page, `ml.current` refuses rather than reading `undefined`.** An absent member has always read as
  `undefined` there, which is right for an existence guard and wrong here: `document.title + ml.current.messages.length`
  would auto-approve with the answer `"titleundefined"`. The name is reserved.
- **All of `ml.current` is protected**, at every depth: a write the dialect can run (an assignment, `++`/`--`, a
  mutating method, `Object.assign`) throws a `TypeError` the model reads, never a refusal, so it raises no approval. A
  write in syntax the dialect lacks (`delete`, `??=`, a destructuring assignment) asks, as any such script does, and the
  approved exec then throws the same sentence. The sentences are shared with an approved exec
  (`src/agent/current-read-only.ts`); a copy the script makes (`{ ...ml.current.run }`) is its own, one level deep.
- **`ml.current.debug`** (`{ userWatches }`, the watches the person shared from the Run state panel) is there only when
  the host adds it, which a worker-hosted run's does (`sw-shared-watches.ts`). A write to it has its own
  sentence ("ml.current.debug is read-only"), since it is the person's words. Its values are computed before the
  survey, each over `{ ml: { current } }` alone, so nothing the model may not read gets into it.
- **Every other field is copied whole** (`adoptCurrent`, `SPECIAL_CURRENT_FIELDS`): `env` (the
  run's environment, `sw-current-env.ts`) today, and whatever is added next. While the facade LISTED its fields, `env`
  was silently absent from every survey and five panel models read it as undefined; a test now compares a survey's
  `Object.keys(ml.current)` with the snapshot's.
- **The print boundary** abridges a large message row (over `ABRIDGE_OVER` characters) into its role, size, a preview
  and the expression that prints it whole, in `console.log` and in a returned value. The VALUE is untouched.
- **Every substitution says so, and the sentence is generated.** `printable` is the one place a print may differ from
  the value, and it records each substitution as a DIFF of the printed object against the original (fields removed,
  added, retyped). `describeSwaps` turns those into notes in JSONPath, relative to what was printed, with sibling
  places as one union: `[console.log printed a VIEW: $[0,3].content REPLACED by virtual $[0,3]['chars','preview','abridged']; …]`.
  The evaluator returns the substitutions STRUCTURED (`prints`), each with its compact JSON, and the FORMATTER writes
  the notes, because only it knows where each part is cut: the model is told of a substitution only if it starts
  inside the part the model was sent, and the panel of those inside its longer copy. The notes go AFTER the clip,
  where the cut cannot remove them, and the panel draws them inside the section they describe, in a cell of their
  own after the output. They stay short however many places there are: a run of indices is a slice (`$[0:40]`, a
  stride `$[0:39:2]`), and past eight places a note names the first and says how many there were. A new kind of
  substitution is described the day it exists, and a test fails if a print differs from its value without a note
  whose paths select exactly the substituted objects.

**What the realms do not cover**: a survey's RESULT. It is a tool result, and reaches the page the way every tool result
does, through the debug stream relayed through the page's window, in every `debugMode` (measured by the
`demo/ml-current-e2e` demo). The realms keep the snapshot from being evaluated in the page; closing that channel is the
site-access work's.

The worker realm is wired for background-hosted runs (`tryReadonly` in `sw-run-host.ts`, above). Its `ml` carries
`dereference` when the host has the run's pointer store, answered in-process; `.pipe()` on the value stays out of
dialect, as on the page. A page-hosted run still evaluates on the page, where its loop and its own pointers live.
Tests: `tests/readonly-current.test.mjs` (the realm, the worker's `ml`, its adversarial and halting cases),
`tests/delegation.test.mjs` (the page leg refuses pointer reads) and `tests/run-start.test.mjs` (the routing, against
the bundle).

### ml.sh in the worker's survey: a script that has started a program is never run again

The worker's survey is the FIRST try at an exec, and what it cannot answer falls through to the next leg: a `needs-page` goes to the
page's world or the person, a refusal goes to the person's approval, and an approved script then runs in an isolated world FROM THE
TOP. For a script of reads that is free. For one that has called `ml.sh.run` it is not: the program would run twice (an `ls` is
harmless, `npm test` or `git commit` is not). So:

- **The rule** (`guardSurvey`, `sw-survey-sh.ts`, called from `tryReadonly` in `sw-run-host.ts`): once the survey has STARTED any
  `ml.sh` call (`run` or `read`, whatever its outcome: ok, error, denied, aborted), the script never runs again on any leg. Every exit
  that would fall through (`needs-page`, a refusal, a thrown `NotInDialect`, any other throw) is the step's FINAL result instead: an
  error to the model naming each call by program and outcome (no output: it has not been through the bounds a result goes through),
  saying the script was stopped there and NOT run again, and that the page work belongs in its own exec. A survey that spent its
  waiting time says that instead, with the limit's figure, and nothing about page work. A run-log record (`routing` /
  `readonly-sh-stopped`) says which exit it was.
- **Started means counted before the judge**, not after the answer: a call waiting on a nested ask already blocks the re-run.
- **No static pre-scan.** A script that names `ml.sh` and, say, `ml.queryAll` is not refused up front: it loses valid scripts that
  never reach the page branch. The cost is the stop above, which only happens to a script that actually did both, in that order.
- **The order that keeps today's behaviour**: a page read BEFORE any call is `needs-page` with nothing run, and falls through as before
  (`tests/redteam-readonly-sh.test.mjs`). A script naming no `ml.sh` is untouched.
- **Each call is bound to the step it is made in**, never to anything the script says: the same `ShCallContext` the isolated route
  builds (run, offset seq, the loop's step, the run's abort signal, its pointers). Stop aborts a call that is waiting or running.
- **The arguments are a plain copy** (`plainCopy`): strings, finite numbers, booleans, `null`, arrays and plain objects of those. A
  dialect String object (what `ml.dereference` returns) is its string; a hole or an accessor is refused (the copy walks the indexes,
  because `map` skips a hole); an `undefined` in an argument slot is an omitted argument; `undefined` nested inside data is refused.

Tests: `tests/sw-survey-sh.test.mjs` (every exit, a denied call then a page read, counted before the answer, Stop mid-call, the
before-any-call order), `tests/ml-sh-survey.test.mjs` (the rule end to end through the real run path), `tests/readonly-sh.test.mjs` and `tests/redteam-readonly-sh.test.mjs` (the facade and the evaluator rule).

### ml.dynamicTools in a survey

With the function surface on, the read-only survey does not answer a script that names `ml.dynamicTools`; it is put to the person.
Reaching the member throws `NotInDialect` with its name (`asking`, `evaluator.ts`), a `typeof` or an existence guard included, and
the script never goes to the page's leg. The survey and the route read the name the same way (`namesDynamicTools`,
`exec-routing.ts`). With no tab the member is absent, as in the JS sandbox. Tests: `tests/exec-world.test.mjs`.

### ml.tasks.tail in a survey

`tail` reads what a task of this run has printed, and nothing else: it claims no result, marks nothing read and ends nothing
(`tailTask`, `sw-tasks.ts`), so a script that falls out of the dialect after one can be run again from the top, unlike one that called `ml.sh`.

- **`wait` and `cancel` ask.** A `wait` claims a result, so a script that ran twice would find it taken; a `cancel` ends a task. The
  facade (`mlFacade`) carries both as names that refuse, so taking one off it first (`const { wait } = ml.tasks`) is put to the person like
  a direct call, and never reads as a member that does not exist. The gate is by identity (`onTasks`, `TASKS_READONLY_METHODS`).
- **The number of reads is bounded.** Each may ask the process host, whose time no step counts, so one costs `TASK_TAIL_STEPS` before it is made:
  `STEP_BUDGET / TASK_TAIL_STEPS` of them spend the whole budget, and the script stops there with the budget's error. In a read-only Python cell the wire charges the same
  (`tasksMember`, `sw-ml-wire.ts`), with `OverBudget`. An approved cell or exec does not pay it.
- **What crosses** is a plain copy of the arguments in, and a scrubbed, faked answer out (`surveyTail`, `fakedMember`), scoped to the run by the
  worker. The answer is not the script's own, so a write to it asks.
- **Python** admits `tail` alone on the facade's class (`_ml_table_inside`, `python-runtime.ts`). It runs lifted, so it takes a `str` and an `int` by
  exact type before anything else, and no method of an object the cell made is run there.

Tests: `tests/ml-tasks-readonly.test.mjs`, `tests/ml-tasks-readonly-python.test.mjs`, and the read-only rows of `tests/ml-tasks-wire.test.mjs` and
`tests/ml-tasks-isolated.test.mjs`.

### ml.fs in a survey

A script that only reads its session's files runs without asking. The members are an allow list (`FS_READONLY_METHODS`, policy.ts), so every
write, every live handle (`open`, `opendir`, `createReadStream`) and any member added later puts the script to the person, and so does a form
of a read that is not one: `readFile` without a text encoding, or with a `flag` other than `r`. Tests: `tests/ml-fs-readonly.test.mjs`.

- **One reader.** The survey holds the client an approved exec's world holds (ml-fs.ts), over a channel of its own to the same reader
  (`src/sw/sw-fs-survey.ts`), so masks, hidden files, a deleted file's sentence and Node's errors are the same in both. The channel sends the
  reader's READ ops only, whatever the facade let through, and closes when the script ends, however it ends.
- **Whose files.** The session is the worker's record of the run. A folder at the top of the disk is free only when `FS_READONLY_ROOTS` names it
  (`files`): one that `ml.fs` serves later asks until it is added there. While the run is covered by privacy mode nothing is read, and an
  answer that arrives under a cover is not handed over, as in an approved exec. A run with no tab reads its session's files, also when a
  page recorded for it is covered (TABLESS_RUN.md: such a run keeps working).
- **What comes back.** Text, names, and `Stats` and `Dirent` rebuilt as frozen data. Their questions (`isFile()`, `isDirectory()`) are a kind of
  their own, `fsnode`, which only the facade can make an object.
- **Halting.** Every request is charged before it is sent: `FS_CALL_STEPS` (5,000), a page of names `FS_PAGE_STEPS` (50,000 for 500 entries,
  settled by what the page held), `statfs` `FS_SPACE_STEPS` (30,000). A file is charged whole at its open, one step for 64 bytes, before its first
  byte is asked for. One script reads at most about 104 MiB, 13 files of the 8 MiB `readFile` allows, or lists about 30,000 names. On one
  laptop, in one run (2026-12-27), over a store in JavaScript, which is slower than the browser's, and 1,000 files, a whole budget took at
  most 5.5 s of CPU, scaled up from one call of each kind. A hex or base64 read measured 10.8 s before its output was charged; with the
  charge it is worked out at about 4.9 s, not measured.
- **Unattended runs** are held to this dialect, so an `exec` there reads its own session's files.
- **With no tab** the reads are answered too. A script outside the dialect that names `ml.fs` is refused there with no card, in its own words
  (`noTabExecFsReads`, `src/sw/no-tab.ts`; run log kind `no-tab-fs`): the JS sandbox an approved script would run in has no `ml.fs`.

### ml.vars in a survey

A `set` is an effect, and a script that leaves the dialect is run again from the top once the person approves it, or never. So a survey's
`set` and `delete` go to a buffer in the worker (`VarsBuffer`, `sw-ml-vars.ts`), made for that one script (`surveyVars`, `sw-vars-door.ts`).

- **Its own reads see the buffer first**, over what the run holds.
- **Kept** in one transaction when the script has ended for good: it answered, it raised an error of its own, it ran out of steps, or it was
  stopped after an `ml.sh` call (that result names what was kept). A commit that fails adds a line naming what was not kept.
- **Dropped** when the script goes to the person or to the page, and when the turn is stopped, so an approved run starts from what the run
  held before the first try. The dialect's rule that a failed attempt leaves nothing behind holds.
- **One after another.** The calls are made in the order the script made them, awaited or not, and the end waits for the last.
- **Admitted by identity** (`onVars`, `VARS_READONLY_METHODS`). The gate that lets a script write only into containers it built is skipped for
  this one object; `set` and `delete` on anything else still meet it. A method taken off the facade is the inert `METHOD_REF`.
- **What crosses** is a plain copy of the arguments (`plainCopy`, and `varToWire` for the value: no getter runs, and a function, a cycle or a
  nesting past 64 levels is refused). What `get` and `keys` answer is a fresh copy, so the script may write to it. Errors are scrubbed and values faked
  with the forms read at that call.
- **Halting.** Each call costs `VARS_CALL_STEPS` before it is made, a value is charged as it is copied, parts it shares counted each time, and a
  read is charged its stored size. A list it answers may be longer than `MAX_COLLECTION`; a step that builds a list that long from it stops. A `pipe` meets the limits `ml.pipe` has, a pattern that can backtrack for hours included.

- **Python** admits `get`, `set`, `keys` and `delete` on the facade's class (`_ml_table_inside`, `python-runtime.ts`). They run lifted, so
  `_var` (`ml-facade.ts`) takes each type EXACTLY (a subclass, whose methods would run outside the gate, is refused), and charges the cell's
  budget as it copies. The buffer is bound to the cell's wire client (`sw-python.ts`), closed before `settleCellVars` keeps or drops it: kept
  when the cell answered or raised, dropped when it left the dialect, was stopped, or the sandbox gave no result. What `get` answers is not a value the
  cell owns, as for every `ml` read: copy it before writing to it (`[*rows, 2]`).

- **Tables.** Python alone sets one, and only an exact `pandas.DataFrame` (`_ml_table_arrow`): each object cell, category and index value is
  checked by exact type before Arrow sees it, so none of their methods runs lifted. The bytes go to the offscreen document beside the call,
  never in it; it stores them for the run it is executing the cell for and names the row to the worker (`CellVars`, `cell-vars.ts`). In a
  survey `get` answers the first 200 rows, and `col` and `records` read whole columns on request (`readStoredColumns`).
- **A worker that restarts** loses a cell's buffer. The offscreen document kept what the cell changed, so the cell's next `ml.vars` call, or the
  result fetched for the new worker, names what was not kept, unless the store says that cell's commit landed (`VarsStore.applied`).

Tests: `tests/ml-vars-readonly.test.mjs`, `tests/ml-vars-readonly-python.test.mjs`, `tests/ml-vars-table.test.mjs`, `tests/ml-vars-offscreen.test.mjs`.

### ml.view.compile in the worker's survey

`ml.view.compile` checks a template against an output the run already holds and answers the view's id, the shape it needs, an outline and
errors: kinds, key names and counts, and no value ([PROVENANCE_TEMPLATES.md](../spec/PROVENANCE_TEMPLATES.md), "Where it is reachable"). A script
that reads only the run and compiles views is answered in the worker with no card.

- **Where it is.** The worker's survey of a run the worker BUILT, for a script that names `ml.view` (`execNames`), as for `ml.sh`. The page's
  realm never has it, and a script naming it never enters the page (`surveyMayEnterPage`), so one that reads the page too goes to the person. With
  `autoApproveReadonly` off every script does.
- **One member.** The facade is a frozen object holding `compile` alone, told by identity (`onView`, `VIEW_READONLY_METHODS`). Detached, called
  through `call`, `apply` or `bind`, rebound or rewritten it is refused, and read as a value it is the inert `METHOD_REF`.
- **One reader, one server.** Both routes read the call's forms with `viewCallArgs` (`src/view/view-call.ts`; the isolated world embeds its source), by
  own data properties, so the host is handed strings and never an object of the script's. Both then ask the same server (`execViews`,
  `sw-view-exec.ts`, over `isoServer`), so a refusal, a failed compile's `{ errors, more }`, the note for a failure the script dropped and the
  step's `views` are the approved exec's. A run privacy mode has covered meanwhile compiles nothing on either.
- **Halting.** Each call is counted and charged BEFORE it runs, in the facade (`mlFacade`, `readonly-exec/policy.ts`; the figures are in `limits.ts`): `VIEW_COMPILE_STEPS` (500), `VIEW_STEPS_PER_TEMPLATE_CHAR` (40) for each character of the
  template up to the compile's own cap of 8,000, and the value's size at `HOST_CHARS_PER_STEP`. The size is known without reading the value
  (`boundSize`), because what a view binds is bounded: 12,000 characters of JSON, or 200 rows of a table. A stored text whose byte count alone puts it past that is refused unread.
  A loop of compiles ends as a budget error, with none of its views kept. At most `VIEW_SURVEY_CALLS` (256) calls, refused ones counted, which
  is what an approved exec may ask the worker; one more puts the script to the person whole, never a part of its answer.
- **Nothing is left behind.** The step's `views` are attached only when the survey is ANSWERED, and a view's name is a field of that record,
  so a script that compiles and then falls out of the dialect, runs out of steps or is stopped leaves no record, takes no name, and its ids
  resolve to nothing. The approved run after it mints the same ids. The one write a refused survey can make is the `lastReadAt` stamp of a stored value it compiled
  against, which delays that value's idle or oldest-read eviction, as any refused read can. The compile itself writes nothing to the run log or the housekeeping log.
- **A call nobody awaited** is finished before the step ends and prints as the sentence saying so, as in an approved exec.
- **The answer is the worker's**, so a write to it asks.

Tests: `tests/view-compile-readonly.test.mjs`.

## The policy realm

A policy (`docs/spec/POLICIES.md`) is a function over one gated call's resolved facts that answers whether the person
needs asking. It runs on every such call, in the approval path, so it has to be pure, halt and do nothing but answer,
which is what the dialect already is. `evalPolicy(source, facts, effect)` evaluates `source`, a script whose value is a
function (`(c) => …`, after any `const` helpers), calls it with `c`, and maps the result: `true` is `effect` (`allow` or
`deny`), `false` is no opinion. Every other outcome is no opinion plus `broken`, the reason the caller stores and the
policy page shows: a parse or dialect refusal, a runtime throw, the budget (`POLICY_STEPS`, 50,000) or the call depth
spent, and a result that is not a boolean. A broken policy fails CLOSED: an `allow` that breaks asks, a `deny` that
breaks asks too, never allows.

These rules differ from a survey, all because a policy is where a quiet mistake becomes a grant:

- **`c` refuses a field it does not have.** `c` is a frozen deep copy of the facts in which every object and array is
  registered as a STRICT facade (`Evaluator.markStrict`). The member-read path (`readMember`, and `prop` for
  destructuring and spread) refuses a key a strict object does not own, so an alias, a destructuring, a computed key,
  optional chaining (`c?.argv0`) and a callback's parameter are all refused alike: nothing lexical decides it. An
  array is strict for its non-index keys only, since `c.argv[1] === "status"` on a one-word argv has to read
  `undefined`. Reading off `null` or `undefined` is a `TypeError` in this realm, as in JavaScript (a survey reads
  `undefined` there), so `c.argv[9].length > 0` is broken rather than a quiet `false`.
- **`==` and `!=` are refused**, in the evaluator keyed on the realm, and also when the policy is PARSED, so a `==` on
  a branch most calls skip is broken on every call rather than on the one that reaches it. An ordering (`<`, `>`, `<=`,
  `>=`) between operands of different types coerces the same way and is refused too (`c.n < "10"`).
- **A string's typo is refused**: a read on a string of a key it does not have (`c.url.lenght`) is a refusal here,
  while its length, indices and methods read as usual.
- **A fact that is `null` is unknown to an `allow`.** The evaluator records the first `null` the policy reads
  (`nullRead`: a strict field read in `strictRead`, a `null` field inside a builtin's or a constructor's argument in
  `noteNulls`), and `buildFacade` sets it up front when a fact list holds a `null` element. An `allow` that holds with
  it set is no opinion, `unknown` naming the fact, and not broken; a `deny` is unaffected. Why and what it costs:
  [policies.md](policies.md#a-null-fact-is-unknown). A new way for a value to leave a strict facade (a builtin that
  reads its receiver's fields, a new binding form) must note a `null` it carries, or the rule has a side door.

`c.effects`, when the consumer passes `effects` (an `EffectsData`, `src/effects.ts`), is the effect set's policy view:
`unknown`, `pairs`, `reads`, `writes`, and the two callables `has(op, kind?)` and `uses(name)`. Those are the only
functions `c` holds; a strict object's OWN function is callable by that rule in `evalCall`, and only `evalPolicy` puts
one there (facts that carry a function, or anything but plain objects and arrays, are refused before the policy runs).
Every resource carries every field any resource kind has (`RESOURCE_FIELDS`), the absent ones `undefined`, so
`c.effects.reads.every((r) => r.inRoot)` over a network read is `false`, not broken, while `r.inroot` still is. On an
undescribed call (`effects: "unknown"`) `has` and `uses` answer `true`, `reads`/`writes` hold the `unknown` resource and
`pairs` holds every operation on it, so a predicate that would allow answers in the direction that asks. A DENY gets
no such direction: every field of the `unknown` resource but `kind` is `undefined`, so `writes.some((r) => r.names ===
true)` does not fire on `rm` while no manifest describes it, and the call asks, while `writes.some((r) => !r.inRoot)`,
which tests an absence, does fire (the policy-sh interview's S4, 2026-10-22). `has` and
`uses` throw on an operation or kind outside the algebra (`has("wirte")`), so a misspelt name is a broken policy and not
a `deny` that never fires.

`Date` in this realm is not the host's. `src/readonly-exec/policy-date.ts` makes a frozen, strict object with `now`,
`parse` and `UTC`, and `new Date(…)` answers a frozen, strict date: both are in the evaluator's `strict` set, so a member
they lack is a refusal, never `undefined`. The time is the instant `evalPolicy` is given (`Evaluator.clock`, which notes
the read as `c.now` does). A date is known by a WeakMap of the ones made there, and the evaluator asks it before its
own rules in four places: an operator (`dateOperator`), a conversion (`converts`, which lets `Number` and unary `+` have
the number and refuses the rest), a lookup by identity (an array's `includes`, a Set's `has`), and the walk before a
serialisation (which counts its ISO text). What is allowed and refused: `docs/spec/POLICIES.md`, "Dates in a rule".

What the realm leaves out: `ml`, `document`, `getComputedStyle`, `console`, and `Promise` (a policy is evaluated synchronously, by
`runSync`, so an `await` is a refusal). The rest of the contract is the dialect's unchanged: no string compiled, the
denied properties, the method gate by receiver kind, ownership (`c` is not the script's, so no write reaches it, and the
caller's facts are copied, never frozen in place), `riskyRegex`, and halting by construction.

A policy is PARSED once and evaluated many times: the tree (or the parse error) is cached by source, the last 256
sources. Each evaluation builds a fresh evaluator and scope, so nothing one evaluation builds survives into the next.

What a copy does: the strictness belongs to the facade objects, so a copy the script makes (`{ ...c }`, `Object.assign({},
c)`, `JSON.parse(JSON.stringify(c))`) is its own plain object and reads an absent field as `undefined`, as JavaScript does.
The rule exists to catch a typo'd field on `c`, which is how a policy names a fact; it does not follow data into the
script's own objects.

Tests: `tests/readonly-policy.test.mjs` (what a policy answers, the facade's refusals through every binding form, `==`,
what it cannot reach, failing closed, the facts untouched, halting in a worker with a timeout).

## Extending the dialect

The rule is in AGENTS.md. Every new construct, method or facade member needs, in the same change:

1. **Escape tests**: try to use the new thing to reach the realm, call an effectful method, write to a page object,
   or smuggle a method out as a value. Each must be refused or inert.
2. **Halting tests**: can it loop without a fixed trip count? Can it change a collection that something is iterating?
   Can it recurse past the depth cap by a route the cap does not see? Can one host call do work proportional to an
   argument, with no budget or size check in front of it?
3. **Failure tests**: if a script uses the new thing and then falls out of dialect, is everything it changed restored?
4. **This file**, updated.

Tests for anything that could loop run in a worker with a timeout (see `inWorker` in the test file), so a regression
fails in seconds instead of hanging the runner.

## Threat questions answered

A review on 2026-10-14 from a session in another project, which had read `sw-cdp.ts` and `sw-isolated-exec.ts` and none
of the dialect, asked six questions and described the design in four claims. The answers, with where each is pinned.

**The design, corrected.**

- *"A parser and a custom evaluator; no `eval` on the read-only path."* Right: no string is ever compiled.
- *"The evaluator runs in an isolated world."* Wrong. It runs in the service worker (`realm: "worker"`, tried first for a
  run the worker hosts) or in the page's MAIN world: a page-hosted run's loop lives there, and a worker-hosted survey that
  reads the page is posted there (`PAGE_TOOL_RUN`, `run-delegation.ts`). No survey runs in an isolated world. Isolated
  worlds (`chrome.userScripts` or CDP) are for APPROVED execs of a worker-built run whose script names `ml.current` or a
  pointer, or whose page is not approved (`exec-routing.ts`). In the main world the page can replace every built-in the
  evaluator calls (`Array.prototype.map`, `Object.create`, `WeakSet.prototype.has`) and take over the page leg, its result
  and its lines. That is accepted: the page leg is given nothing of the run's (pointer reads are refused there, and
  `ml.current` is a refusal on the page realm), so what the page can do to it is misreport its own content, which it can do
  through its DOM anyway (`docs/dev/site-access.md`, "What the page can forge").
- *"A failed check, a non-read-only operation, the step budget or a heuristic falls through to plain `eval`, which always
  needs approval."* Half right. A REFUSAL (`NotInDialect`/`Denied`: a shape outside the grammar, a denied property, a
  method not allowed for its receiver, a write to something the script did not build, a budget or size cap, a risky
  pattern) goes to the approval gate. A RUNTIME error (a missing method, a script's own throw) is reported to the model
  with nobody asked ("A missing method is not a refusal"). Approval is a person approving that one call's code on its card;
  an unattended run refuses instead. The approved script then runs from the start as real JavaScript: `eval` in the page's
  main world, CDP `Runtime.evaluate` in the main world when the page's CSP forbids `eval` (a worker-built run with the CDP
  setting on), or an isolated world as above, and nowhere when that world is needed and none is available.
- *"Network access is mediated: a fetch needs approval for its domain."* The dialect has NO network access of its own
  choosing. `ml.fetch` there answers only from a cache of URLs an approved call already fetched, in either realm, and
  refuses `fresh` and credentialed modes; nothing else it can construct, call or read starts a request
  (`tests/e2e/readonly-loads.spec.mjs`), except `ml.embed` (added 2026-10-29): the page's own `ml.embed`, so the worker
  sends it to the configured embedding model on the configured server, with nothing the script names but the strings.
  Outside the dialect the authority is not a wrapper in some world but the worker (`fetchUrlFor`, `sw-fetch-url.ts`),
  which judges each request by the sender the browser reports, and approval is per URL, with the origin-wide
  auto-approvals `docs/dev/site-access.md` lists under "What an approval lets leave".

**1. The main-world stream binding.** Real, already pinned as a `todo` in `tests/redteam-isolated.test.mjs`, and not
fixed here. When it is live: only `cdpEval`, which runs only for an APPROVED exec of a worker-built run routed to the
main world (a plain script on an approved page), after the page's CSP blocked the main-world `eval`, with the CDP setting
on and streaming on. Never for a survey and never on an unapproved page. While it runs, the page's scripts (and, since
`Runtime.addBinding` is given no context name, the main world of every frame the target holds, by the protocol's
description, not measured) can call `__mlCdpStream`, and the listener checks neither context nor caller. What that adds
over what the page already has is small: the exec runs in the page's world, where the page can call the console the
wrapper has replaced (its lines then reach the model's RESULT, not only the stream), replace the `JSON.stringify` the
wrapper uses, or change the DOM the script reads. What it does add: callers in other frames, which cannot reach the top
frame's console; and a marker that outlives the call, since `Runtime.removeBinding` only unsubscribes the client and
leaves the function on the global (CDP's documentation). The options, and what each buys:

| Option | Buys |
| --- | --- |
| Accept only `executionContextId` equal to the context the exec was evaluated in | Removes every caller outside the top frame's main world: other frames, other worlds. Cheap. Nothing against the page itself. |
| A per-call nonce in the payload | Nothing beyond the context check: the nonce is in main-world code, and the page reads it by replacing the binding's global or `JSON.stringify`, or from an `Error().stack` in a page function the script calls. |
| A per-run unguessable binding name | Nothing against an active page, which enumerates `window` for a new function. |
| Capture with `Runtime.consoleAPICalled` instead of patching the console and the binding, keeping only calls whose stack holds a frame of the evaluated script (`//# sourceURL=wml-exec-<nonce>`, with async stack depth on) | Removes the channel for spontaneous page code (timers, handlers, observers), by either route. Leaves page functions the script itself calls, and a page that learnt the source URL from such a call and can still create a script. Costs: arguments arrive as RemoteObjects, so output is formatted differently from the in-page `JSON.stringify`. |
| Label main-world output in the result the model reads: produced in the page's own world, which can write into it | The only option that covers the DOM, which no mechanism can. Costs a line of tokens per main-world exec; the isolated route already adds a note of where it ran. |

Proposed: the context check and the label; the console capture if streamed output from strict pages matters enough to
pay for its formatting change. Built in SITE_PRESENCE.md step 1: the context check (turning Runtime off and on reports every
live context, and every evaluate names the top frame's main world), the global deleted in the wrapper's finally, `console` as a parameter instead of a patch, and
the label (a first line, `page-writable (ran in page world):`, on a main-world exec's whole result). The page itself can still call the
binding during the exec: the `todo` in `tests/redteam-isolated.test.mjs`.

**2. Redirects past an approval.** Not a question for the dialect, which fetches nothing. For `fetch_url` and an approved
exec's `ml.fetch`: real on the origin-wide auto-approved paths, `docs/dev/site-access.md`.

**3. An approved domain is a write channel.** The dialect has no approved-domain path. The tools do:
`docs/dev/site-access.md`, "What an approval lets leave".

**4. One built-in call, unbounded.** Real, four ways, fixed here: the "How it was lost" paragraph and the cost rows under
[Halting](#halting), each with a HALTING test in a worker with a timeout in `tests/readonly-soundness.test.mjs` that hung
before the fix. Checked and bounded already: `repeat`, `padStart`/`padEnd`, `Array(n)`/`new Array(n)`, `Array.from({
length })` (checked before they run); `fill` (cannot grow an array); a callback a host method calls (`sort`'s comparator,
`map`, `forEach`) is the script's own arrow and is charged per node it evaluates, under the same budget and depth cap.
Its RETURN value was not, until a second review of this change: a comparator's result is ToNumber'd and a replacer's
ToString'd by the host, so `[1, 2, 3].sort(() => d)` expanded a shared-part array unwalked. It is now walked for the host
calls that coerce it (`sort`, `replace`, `replaceAll`, `JSON.stringify`); `map`, `reduce` and `Array.from` store what
their callback returns, which is walked where it is later expanded. That review also found an `ml` member's arguments,
a Map or Set's contents, and a long string consumed by a key, a comparison or a fixed-slice read unwalked or uncharged,
all fixed with HALTING cases in the same file;
`JSON.parse` is linear in its string, now charged. Bounded only by V8's own string limit (about a second of work, then a
`RangeError`): `join` of very long strings, a `replace` whose replacement is long, and `JSON.stringify` with an indent
over deep nesting (5,000 levels, 755 ms). Polynomial regex backtracking, open when this was written, is priced since 2026-10-22 (the `REGEX_UNITS_PER_STEP`
row). Open: DOM query cost on the page realm (Known gaps).

**5. Reads that run page code, or make the browser fetch.** On the page realm, yes for a read: a getter, a `Proxy` trap,
a page object's own `then`, run by `await`, `return`, `Promise.all` and `.then()`, `toJSON` in `JSON.stringify` (a
`toJSON` is also something a SCRIPT can write, in either realm, on an object or array it built: the expansion walk
refuses an array or a plain object that carries one as its own field, whoever wrote it, since what it returns would be
serialised unwalked. It does not refuse a FUNCTION that carries one: a page's function inside a page array or a page
object has its `toJSON` run. `JSON.stringify({ a: f })` and `JSON.stringify([f])` with `f` read from the page by name
run none, since such a read gives the inert reference. The `then` and the `toJSON` entries hold for a page's function as
for any page object, also when it is an item of a list the script built or what a callback answered; the function itself
is never called), `Symbol.iterator` in a spread, `for…of`, destructuring, `Promise.all` or `Promise.allSettled` over a
page iterable, and a redefined prototype method, which is every built-in call. Accepted, as above: it is the page's
world and the page leg holds nothing of the run's. A conversion is not among them: what a host call or an operator would
convert is judged first, so a page object's `valueOf`, `toString` and `Symbol.toPrimitive` do not run (`converts`,
below). The same judging covers a String or Number object written as JSON, each own field of an options object or array,
and a String object that is walked. A method the script calls by name on a page's value (`o.toString()`, `o.join(',')`)
is a call, not a conversion, and is the page's if the page redefined it. So is what a search calls on a page's regex:
its `exec`, its `Symbol.match` and the like. What a page's own `Symbol.matchAll` answers stays the page's: never walked,
never written (`matchAllOf`). The collection constructors, `Array.from` and `Object.fromEntries` take no iterator from a
page. `tests/readonly-soundness.test.mjs` pins that a getter, a page object's `then` and a page function's `toJSON` run,
and that the page realm has no `ml.current`. The worker realm reads only copies of data (`ml.current`, deep-copied;
pointer values, strings and tables), and the expansion walk added here reads members as data, never running a getter.
Network: none. In Chromium 151 a survey that reads computed style (background images, fonts, a `::before` URL), geometry
(`offsetHeight`, `getBoundingClientRect`, `innerText`) and attributes of elements in a `display:none` subtree, on a
`display:none` element and of a lazy image below the fold starts no request (`tests/e2e/readonly-loads.spec.mjs`, the
dialect bundled into a real page). Settled by measurement, not by the specification, which does not say. A read that
forces layout costs time, which is the page realm's DOM gap above.

**6. The fallback.**

- *Detected before it acts.* Yes, for everything the dialect itself does: the method gate (`methodAllowed`), the
  ownership and iteration checks on a mutator, `preflight` on a host call and the ownership check on an assignment all run
  before the call or the write. The one thing a survey changes outside itself, `ml.answer`, is restored on a refusal
  (`checkpoint`). Pinned by the ADVERSARIAL and FAILURE tests in `tests/readonly-exec.test.mjs` and the other
  `tests/readonly-*.test.mjs`. On the page realm a getter the survey reads may write; that is the page's code (item 5).
- *Re-run after approval.* Yes: the approved script runs from the start, in a new realm, so its reads happen twice and the
  page may have changed in between. The person approves the CODE, never the try's result: a refused try's streamed lines
  are discarded before the gate opens ("It streams, and a refused try takes its lines back"). No request is repeated,
  since the try makes none.
- *State a later survey inherits.* Each survey builds a fresh evaluator, root scope and facade; nothing of the dialect's
  persists between calls. What persists and a survey reads: the page (on the page realm, an approved main-world exec can
  replace a built-in that a later page-leg survey calls, which the page itself can also do); and the two `ml.fetch`
  caches, filled only by approved fetches and holding frozen copies. An isolated world's `state` (`__mlState`) is never
  read by a survey. Approval state (grants, consents, the site lists) lives in the worker and is judged by `sender`, so no
  approved script in any world can write it.

## Known gaps

- The regex bound is a WORST case over the input's runs, not a measurement, so it can refuse a search that would have
  been fast: `^.*ERROR.*$` with `gm` over a 1.5 MB log of 150-character lines is charged 2.5M of the 3M steps, because
  a line of nothing but `ERROR` really is quadratic in its length. `riskyRegex` still refuses `(?:x|y)+` with the
  dangerous shapes, and syntax the bound does not read (a modifier group, `(?i:…)`) is refused on any input. On the
  page realm a page RegExp's `source` and `flags` are read through the page's getters, so the page can misprice a
  search, which only holds its own main thread.
- On the page realm, a DOM read is O(the DOM) and the step count does not see it: `querySelector` on a page built to
  be huge, a selector whose descendant combinators backtrack over a deep tree, a read that forces layout. Only the
  page's own main thread is held, which the page could do to itself anyway, so it is not charged.
- `while` does not widen the page-realm DOM-read gap above: nested `for…of` already reaches about 3M such reads
  within the same budget.
- The halting rules are conservative too: a callback that mutates the array its own `.map` is walking is refused,
  although array methods fix their length and would halt.
- `join` on an array of very long strings can allocate up to V8's string limit before the result check refuses it.
- It is not a sandbox against a determined attacker crafting new reflection tricks; that is what SES (Hardened
  JavaScript) is for. It is an approval-fatigue reducer for an honest model that fails closed.

## Related designs

- **Starlark** (Bazel's configuration language) guarantees termination by construction: no `while`, no recursion by
  default, and mutating a collection while iterating over it is an error. This dialect took the other route (ruling 104):
  every step spends from a budget, so any loop form is bounded.
- **The eBPF verifier** admits a program into the kernel only if it can show the program terminates and stays in
  bounds, and refuses it otherwise. Same shape: execution gated on what the program provably cannot do.
- **smolagents' local executor** walks agent-written Python with an import allowlist and an operation cap.

What this dialect adds is using membership as the approval decision: in the dialect, it runs without a prompt; one
construct outside it, and a person is asked.

## Names from earlier execs, and `delete name`

A survey takes part in the names that last across a run's execs (`docs/spec/ONE_EXECUTOR.md` section 9) through `evalReadonly`'s
`names` option (`SurveyNames`); without it nothing below exists. Rows: `tests/readonly-names.test.mjs`.

- **A frame of its own.** The names a script uses are bound between the environment's frame and the script's (`Evaluator.bindKept`),
  each built new from a checked copy (`name-copy.ts`), so a survey never holds a value another script holds. A name the environment
  has is never bound over.
- **Two kinds by who made them.** A read-only exec's name is built `owned`: it may be changed in place and assigned, and is compared
  with its copy at the end. An approved exec's is NOT owned and refuses assignment, so every write to it or to a part of it asks: the
  copy is not the live value, and an edit here would leave two values under one name.
- **A copy is all of a value or none of it.** `takeCopy` reads own data properties by descriptor. An accessor, function, class instance,
  node, symbol key or hidden field anywhere in it means the name has no copy (`"kind"`); so does passing the bound (`"large"`).
  So does a part of `ml.current` an approved exec kept as it is (`const u = ml.current.usage`), since its guard is a Proxy: a later
  survey that reads `u` asks. Data taken out of it (`{ ...ml.current.run }`, a mapped list) has a copy (`tests/current-kept-names.test.mjs`).
- **A copy may be the page's word.** `checkCopy` rebuilds one field by field: only its eight node shapes, byte arrays by a fixed list of
  constructors, references inside the table, and no index or `length` as an extra field.
- **`delete name`** parses with a bare name only; `delete o.k` and `delete rows[0]` are refused by the reader, whatever they are on. The
  evaluator accepts it only for a name the caller listed and nothing nearer declares. It removes a binding and touches no object, so a
  loop over the value goes on over the same elements.
- **Failure.** What a survey leaves is read when it was ANSWERED: with a value, with the script's own error, or out of steps. A refused,
  deferred or stopped one leaves nothing.
- **Halting.** Nothing here loops: a copy is bounded in characters before it is walked, and a small copy with shared parts meets
  `expands` like any value the script built.

## The rule for extending the dialect

**RULE — extending the dialect requires adversarial tests.** Any time you add a construct to the
read-only dialect (a new statement/operator/pattern, a new allowed method, a new facade member),
you MUST — without being asked — add ADVERSARIAL tests that try to abuse the NEW pattern to reach
something it shouldn't (extract/invoke an effectful method, walk to `window`/`constructor`/a realm,
mutate, spend tokens, loop unbounded) and assert each is REJECTED (`NotInDialect`/`Denied`) or
rendered inert (the `METHOD_REF` sentinel). A new binding form (e.g. destructuring) must be probed
for whether it can bind a live method or reach a denied prop; a new allowed method for whether its
return leaks the realm. The invariant is unchanged: gaps degrade to "asks the human," never to "runs
unsafely" — new tests prove the new surface keeps that.

  **A new allowed method that takes a callback needs nothing new** (`onlyOurFunctions` covers it), but its row goes in the red team's
  callback file and a script-written arrow must still work in it. A method that CALLS something else it is handed (a getter, a
  `toString`, a `valueOf`) is the coercion rule above.

  **A new allowed method is decided in `policy.ts` `CONVERTS` (which arguments the host converts to a primitive) or `NO_CONVERSION` (with a reason).**
  `tests/readonly-convert.test.mjs` fails for a method in neither.

  **The escape tests are not enough on their own: re-check the whole CONTRACT, not just the new surface.** An
  extension can break an argument made for an EARLIER one, and nothing notices: `for…of` was argued terminating
  because nothing could grow an iterable, and the next day's owned `Set`/`Map` mutators made
  `for (const x of a) a.push(x)` run forever. So every extension also gets, in the same change: HALTING tests (can it
  loop without a trip count fixed at the start, change a collection something is iterating, recurse by a route
  `MAX_CALL_DEPTH` does not see, or do work proportional to an argument inside one host call with no budget or size
  check in front of it?), FAILURE tests (a script that uses it and then falls out of dialect leaves nothing behind),
  and an update to `docs/dev/readonly-exec.md`. Anything that could loop is tested in a worker with a timeout, so a
  regression fails instead of hanging the runner.

## Traps

- **Gaps degrade to "asks the human", never to "runs unsafely"**, and each extension's tests prove it still does.
- **An extension can break an argument made for an EARLIER one** (`for…of` and the owned `Set`/`Map` mutators):
  "The rule for extending the dialect" above.
- **A host method calls its callbacks itself, so it is handed only functions the script wrote.** `onlyOurFunctions`
  (`evaluator.ts`) runs at the host-call site, after the arguments are evaluated and before anything runs: a function
  argument that is not in `ourFns` and not one of the engine's own bare roots (`INTRINSIC_CALLBACKS`: `String`, `Number`,
  `Boolean`, `Array`, `parseInt`, `parseFloat`, `isNaN`, `isFinite`, matched by identity, so a rebound name or another
  realm's `Number` is refused) is `NotInDialect`, the message naming the method. One predicate for every method, not a
  list: `map`/`sort`/`Array.from`/`JSON.parse`'s reviver/`forEach` of a Set, a Map or a DOM collection all take the same
  path, and a method added to the whitelist later is covered. A function a page handed back as data (`ml.models()` can)
  therefore never runs during a survey. Three admissions beyond the script's arrows: the realm's own bound `getComputedStyle` (`Evaluator.ownGetComputedStyle`, compared by identity, never by the name in the script's frame, which a
  script can shadow; the worker has none, so a bare one there stays refused); a member reference such as `Math.abs`, which is the inert `METHOD_REF` and
  throws its own refusal if the host calls it; and the intrinsics above. Six of those intrinsics COERCE (`COERCING_CALLBACKS`: all
  but `Boolean` and `Array`), so the host would run an element's own `valueOf`/`toString`: as a callback they are admitted only over an
  array whose elements pass `joinsData` (data, no getters, no objects), for `map`/`filter`/... and `Array.from(arr, Number)`; over a
  Set, Map or other receiver they are refused.
- **A kind decided by `Object.prototype.toString` is a page's choice.** Borrow the intrinsic that throws without the
  internal slot (`policy.ts`: `isStringObject`, `isRegExpObject`, `drainIterator`); the internal slots are realm-agnostic, so a foreign realm's real value still passes.
- **`join` turns only data into text.** The host's `join` coerces each element by running its own `toString`/`valueOf`, so an
  array reaching `join`, `toString`, `+`, a template or a `sort` with no comparator (its default order is by `ToString`, and `sort(undefined)` is that sort) is checked first (`evaluator.ts` `joinsData`, before `expands`): a primitive or an
  array of them passes, where each array at every level, but for the receiver of a method called by name, finds this realm's own `toString`, `join` and `valueOf` and no
  `Symbol.toPrimitive` (`arrayConvertsByIntrinsics`, by descriptors up the prototypes), so an array or a class with a conversion of its own, and another realm's array, ask when they are converted; any other element (a page object, a script-built one with a `toString` arrow, a Date, a function) is
  `NotInDialect`, as is an object or function SEPARATOR (judged by `typeof`, before anything stringifies it), a getter or an inherited index (own data descriptors are read, never run). A Proxy array's traps are page
  code by design and are not made worse, here and in `Object.fromEntries`, which reads its pairs the same way.
- **Whatever a host call or an operator CONVERTS is judged once, by provenance** (`evaluator.ts` `converts`). A host method converts an
  object argument with ToString or ToNumber, which runs the object's own `toString`/`valueOf`, so each converting position
  (`CONVERTS` in `policy.ts`, by receiver kind and method: the string, array-index, number, Math, `Number.parse*`, `Date.parse`/`UTC`,
  `JSON.parse`, DOM finder, `getAttribute`/`matches`/`closest`, `getPropertyValue`/`item`, regex-search and locale-options positions, the last by each field too: `READS_FIELDS`, the host being handed a copy of the judged fields), the converting
  bare roots (`String`, `Number`, `parseInt`, `parseFloat`, `isNaN`, `isFinite`, `getComputedStyle`'s pseudo-element), the converting constructors (`CTOR_CONVERTS`: `new Date`, `new String`, `new Number`, `new RegExp`, `new Error`; a collection constructor's iterable is judged by `iterates`: only a string, an array, a Set or a Map with no `Symbol.iterator` of its own, since the host would call a page's iterator (one whose class or realm answers another iterator is given as a list of its contents, read by the intrinsic `forEach` or as own data), and `Array.from`'s first argument by the same rule plus a DOM collection or a script-built array-like; `Object.fromEntries`'s argument by the collection rule or as the script's own `matchAll`, each pair an array read as own data and each key judged as converted; `JSON.stringify`'s space is `CONVERTS` position 2; `NO_CTOR_CONVERSION` holds the rest, and a test enumerates `SAFE_CONSTRUCTORS`), and every operand
  of an operator, a template and a computed key goes through it. It answers the value to USE: a primitive is itself; a String object is
  its primitive, read by the intrinsic's slot, so its own `toString`/`valueOf`/`split` and a Proxy around it are never looked up (a
  String object receiver is called as its primitive); an array passes `joinsData`; a RegExp passes where a pattern is taken; an object the
  SCRIPT built (`owned`) passes only if its own `toString`/`valueOf`/`Symbol.toPrimitive` are arrows the script wrote and it has no own
  `Symbol.toStringTag` and only intrinsic prototypes (`convertsByIntrinsics`); anything else, a page's object included, is
  `NotInDialect` naming the method or operator and never the value (the survey asks). Every value judged for a host call or an operator is held
  until it ends (`judged`, `letGo`), so a script's arrow that the conversion runs and that writes into one of them is refused. The answer of a comparator or a grouping function is converted as JavaScript converts it; a conversion method that answers with a page object asks. `++` and `--`, a `sort` comparator's and a replacer's answer, a regex's `lastIndex` and the members of
  `ml` that convert an argument (`ML_CONVERTS`) go through the same predicate. A String or Number object that is written as JSON (`JSON.stringify`, a replacer's answer included, a printed value and the returned one) must find this realm's own conversions, as an array must (`boxWritesByIntrinsics`), or the survey asks. A String object that is walked (`for…of`, a spread, destructuring, `Promise.all`, `allSettled`) is walked as its primitive (`walked`), since the String iterator converts it. The keys of one `Object.fromEntries` are charged as they are read and share one `MAX_EXPANDED`. Never decided by inspecting a page's object, since
  inspection can itself run its traps. A function converts through its own `toString` too, so only an arrow the script wrote (or the inert method reference) passes; any other function is `NotInDialect` (a callback position is also `onlyOurFunctions`'s). **Every admitted method is in
  `CONVERTS` or `NO_CONVERSION`** (with a reason); `tests/readonly-convert.test.mjs` walks `METHODS_BY_KIND` and fails for a method in
  neither, so a method added to the whitelist is decided. An operand String object is still charged its length (`expands` runs on the original before it is unboxed). A page's `Date` or element used as an operand now asks (a `new Date` the script made
  passes). `tests/redteam-coerce-args.test.mjs` is the measured list of 35 positions.
