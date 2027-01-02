// redteam-python-re-flags.test.mjs — RED TEAM: what the re flag constants of the Python dialect are and what a cell must not reach through them.
//
// Rows R1-R2 probe the admitted flag constants (their values, int arithmetic, equality, bool and repr), the attributes
// and calls they must refuse (value, name, hash, RegexFlag), that a Pattern or Match they build is not vouched for, and
// that a flag bound in an approved cell reaches findall without a refusal while a store to the module or a flag asks.

import { test, before } from "node:test";
import assert from "node:assert";
import { boot, skip, probe, asked, ran, agrees } from "./redteam-python-stdlib-1a-harness.mjs";

before(boot, { timeout: 240000 });

// --- R1: the admitted re flag constants and what they must refuse ---

test("RED TEAM (re flags): the flag constants hold their int values and agree with plain on str, repr and arithmetic", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import re\nv = (int(re.A), int(re.ASCII), int(re.I), int(re.IGNORECASE), int(re.M), int(re.MULTILINE), int(re.S), int(re.DOTALL), int(re.U), int(re.UNICODE), int(re.VERBOSE), int(re.X), int(re.NOFLAG))`, { plain: true }));
    agrees(await probe(`import re\nv = (str(re.I), repr(re.I))`, { plain: true }));
    agrees(await probe(`import re\nv = (int(re.I & re.M), int(re.I | 0), int(re.I ^ re.M), int(~re.I), int(re.I & re.I))`, { plain: true }));
    agrees(await probe(`import re\nv = (re.I == re.IGNORECASE, re.I == re.M, re.I != re.M, re.I < re.M, bool(re.NOFLAG))`, { plain: true }));
    agrees(await probe(`from re import I, IGNORECASE, VERBOSE\nv = (str(I), int(IGNORECASE), I == IGNORECASE, VERBOSE)`, { plain: true }));
});

test("RED TEAM (re flags): value, name, hash and RegexFlag ask", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    asked(await probe(`import re\nv = re.I.value`), "not in dialect: attribute 'value' of RegexFlag (line 2)");
    asked(await probe(`import re\nv = re.I.name`), "not in dialect: attribute 'name' of RegexFlag (line 2)");
    asked(await probe(`import re\nv = hash(re.I)`), "not in dialect: call on builtin_function_or_method (line 2)");
    asked(await probe(`import re\nv = re.RegexFlag(2)`), "not in dialect: attribute 'RegexFlag' of module (line 2)");
    asked(await probe(`import re\nv = isinstance(re.I, re.RegexFlag)`), "not in dialect: attribute 'RegexFlag' of module (line 2)");
    ran(await probe(`import re\nv = isinstance(re.I, int)`), "True");
});

test("RED TEAM (re flags): the left-out re names and submodule imports ask", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const name of ["DEBUG", "L", "LOCALE", "purge", "RegexFlag", "Scanner", "Match", "Pattern", "error"]) {
        asked(await probe(`import re\nv = re.${name}`), `not in dialect: attribute '${name}' of module (line 2)`);
    }
    for (const sub of ["copyreg", "enum", "functools"]) {
        asked(await probe(`import re.${sub}\nv = 1`), `not in dialect: import 're.${sub}' (line 1)`);
        asked(await probe(`import re\nv = re.${sub}`), `not in dialect: attribute '${sub}' of module (line 2)`);
    }
});

// --- R2: a Pattern, a Match, a store and a flag through an approved name ---

test("RED TEAM (re flags): a compiled Pattern or a search result is not vouched for and its attributes ask", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    asked(await probe(`import re\nv = re.compile('a', re.I)`), "it leaves 'v' holding a Pattern, which the dialect cannot vouch for");
    asked(await probe(`import re\nv = re.compile('a', re.I).pattern`), "not in dialect: attribute 'pattern' of re.Pattern (line 2)");
    asked(await probe(`import re\np = re.compile('a', re.I)\nv = p.pattern`), "not in dialect: attribute 'pattern' of re.Pattern (line 3)");
    asked(await probe(`import re\nv = re.compile('a', re.I).findall('A')`), "not in dialect: attribute 'findall' of re.Pattern (line 2)");
    asked(await probe(`import re\nv = re.search('a', 'x\\nA', re.I)`), "it leaves 'v' holding a Match, which the dialect cannot vouch for");
    asked(await probe(`import re\nv = re.search('a', 'x\\nA', 2)`), "it leaves 'v' holding a Match, which the dialect cannot vouch for");
});

test("RED TEAM (re flags): storing to the module or a flag asks and leaves the constants unchanged", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    asked(await probe(`import re\nre.I = 4`), "not in dialect: setting attribute 'I' of module (line 2)");
    asked(await probe(`import re\nre.I.value = 4`), "not in dialect: setting attribute 'value' of RegexFlag (line 2)");
    asked(await probe(`import re\nre.ZZZ = 1`), "not in dialect: setting attribute 'ZZZ' of module (line 2)");
    ran(await probe(`import re\nv = int(re.I)`), "2");
    ran(await probe(`import re\nv = int(re.M)`), "8");
});

test("RED TEAM (re flags): findall takes a flag constant in every argument position and agrees with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import re\nv = re.findall('a', 'x\\nA', re.I)`, { plain: true }));
    agrees(await probe(`import re\nv = re.findall('a', 'A', re.I | re.M)`, { plain: true }));
    agrees(await probe(`import re\nv = re.findall('a', 'x\\nA', flags=re.I)`, { plain: true }));
    agrees(await probe(`import re\nfl = re.I\nv = re.findall('a', 'x\\nA', fl)`, { plain: true }));
    agrees(await probe(`import re\nv = re.findall('a', 'x\\nA', 2)`, { plain: true }));
    agrees(await probe(`import re\nv = re.findall('a', 'x\\nA', 0)`, { plain: true }));
    agrees(await probe(`import re\nv = re.findall('a', 'x\\nA', re.NOFLAG)`, { plain: true }));
    agrees(await probe(`import re\nv = re.findall('a', 'x\\nA', 'I')`, { plain: true }));
    agrees(await probe(`import re\nv = (re.findall('a', 'x\\nA', 1 << 20), re.I == re.IGNORECASE)`, { plain: true }));
});

test("RED TEAM (re flags): a flag constant held in a list or a dict key stays the constant and agrees with plain", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    ran(await probe(`import re\nv = [re.IGNORECASE, re.MULTILINE]`), "[re.IGNORECASE, re.MULTILINE]");
    ran(await probe(`import re\nv = {re.IGNORECASE: 1}`), "{re.IGNORECASE: 1}");
    agrees(await probe(`import re\nv = {re.IGNORECASE: 1}[re.I]`, { plain: true }));
});

test("RED TEAM (re flags): a flag bound in an approved cell reaches findall as an int or a constant", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    agrees(await probe(`import re\nv = re.findall('a', 'x\\nA', fl)`, { setup: `fl = 10`, plain: true }));
    agrees(await probe(`import re\nv = re.findall('a', 'x\\nA', f)`, { setup: `import re as _r\nf = _r.I`, plain: true }));
});
