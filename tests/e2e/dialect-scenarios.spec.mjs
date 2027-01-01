// dialect-scenarios.spec.mjs — what each read-only dialect (exec's JavaScript, python_exec's Python) runs unasked, asks
// about or refuses, for ordinary scripts a model writes, in the built extension with the scripted model.
//
// Each row is a run of its own (its own session files and Python worker, so an approved cell's outside mark cannot reach
// another row) in one shared browser. The person approves every card; a row then states whether the call ran with no card
// ("ran"), after one ("asked", with the reason the worker recorded), or was answered with no card and nothing run
// ("refused"). A row pinned "asked" is what happens today, not what should: a later change to a dialect shows up here as a
// changed row. Settings are a new install's (`autoApproveReadonly` on) except `autoApprovePython`, which is off by
// default and on here; one row and one replay keep the default. `DIALECT_OUT=<file>` writes what each row measured.
import { test, expect } from "./fake-log-fixture.mjs";
import http from "node:http";
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { launchExtension, configureExtension, waitForMl, watchSessionEvents } from "./harness.mjs";
import { startFakeLlm } from "./fake-llm.mjs";

test.describe.configure({ mode: "default" });

const HERE = dirname(fileURLToPath(import.meta.url));
const STDLIB = join(HERE, "../../dist/pyodide/python_stdlib.zip");
const HAS_FORK = existsSync(join(HERE, "../../dist/pyodide/pyodide.mjs")) && existsSync(STDLIB) && readFileSync(STDLIB).includes("restricted.py");
const NO_TAB = -1;   // no-tab.ts `NO_TAB`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- what each run starts with ---

const FILES = {
    "agent/sales.csv": "region,month,units,price\nnorth,2026-01-05,10,2.5\nsouth,2026-01-19,20,3.0\nnorth,2026-02-02,30,2.5\neast,2026-02-20,5,4.0\n",
    "agent/regions.csv": "region,manager\nnorth,Ada\nsouth,Grace\neast,Linus\n",
    "agent/config.json": JSON.stringify({ name: "demo", limits: { max: 10, min: 1 }, tags: ["a", "b"] }),
    "agent/notes.md": "# Notes\n\nTODO: check north\nDONE: load data\nTODO: plot units\n",
    "agent/logs/app.log": "2026-01-05 10:00:00 INFO start\n2026-01-05 10:01:00 ERROR disk\n2026-01-06 09:00:00 INFO stop\n",
};

const PAGE = `<!doctype html><html><head><title>Catalogue</title><style>h1{color:rgb(10,20,30)}.old{display:none}</style></head><body>
<h1 id="top">Catalogue</h1><h2>Tools</h2><h2>Parts</h2>
<nav><a href="/a">Alpha</a> <a href="https://example.com/b?q=1">Beta</a> <a href="https://example.org/c">Gamma</a></nav>
<table id="items"><thead><tr><th>name</th><th>price</th><th>stock</th></tr></thead><tbody>
<tr data-sku="h1"><td>hammer</td><td>$12.50</td><td>3</td></tr><tr data-sku="s1"><td>saw</td><td>$20.00</td><td>0</td></tr>
<tr data-sku="n1" class="old"><td>nail</td><td>$0.10</td><td>500</td></tr></tbody></table>
<form><input name="q" type="search" value="bolt"><select name="s"><option selected>price</option></select><button type="button">Go</button></form>
<script type="application/ld+json">{"@type":"Store","name":"Demo Store","opened":"2020-03-01"}</script>
</body></html>`;

// --- the scenarios ---

/** A row: `tab` false is a run with no tab; `setup` are calls made first in the same run, not measured. */
const js = (id, tab, script, outcome = "ran", extra = {}) => ({ id, lang: "js", tab, script, outcome, ...extra });
const py = (id, script, outcome = "ran", extra = {}) => ({ id, lang: "py", tab: false, script, outcome, ...extra });

const SCENARIOS = [
    // --- exec, no tab: computation ---
    js("js-math", false, "const xs = [3, 1, 4, 1, 5, 9, 2, 6];\nconst mean = xs.reduce((a, b) => a + b, 0) / xs.length;\nconst sd = Math.sqrt(xs.reduce((a, b) => a + (b - mean) ** 2, 0) / xs.length);\nreturn { mean, sd: sd.toFixed(3), max: Math.max(...xs), sorted: [...xs].sort((a, b) => a - b) };"),
    js("js-map-set", false, "const words = 'a b a c b a'.split(' ');\nconst counts = new Map();\nfor (const w of words) counts.set(w, (counts.get(w) || 0) + 1);\nreturn { unique: [...new Set(words)], top: [...counts.entries()].sort((a, b) => b[1] - a[1]) };"),
    js("js-regex", false, "const text = 'id=42 name=ada\\nid=7 name=grace';\nreturn [...text.matchAll(/id=(?<id>\\d+) name=(?<name>\\w+)/g)].map(m => ({ ...m.groups }));"),
    js("js-date", false, "const a = new Date('2026-01-05T10:00:00Z');\nconst b = new Date('2026-02-20T00:00:00Z');\nreturn { days: Math.round((b - a) / 864e5), iso: a.toISOString(), weekday: a.getUTCDay() };"),
    // Refused: `new Intl.…` is not a listed constructor, and the no-tab sandbox has no Intl.
    js("js-intl", false, "const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'EUR' });\nconst day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' });\nreturn [money.format(1234.5), day.format(new Date(0))];", "refused", { value: /(Intl|URL)/ }),
    // Refused: `new URL` is not a listed constructor, and the no-tab sandbox has no URL.
    js("js-url", false, "const u = new URL('https://example.com/search?q=hammer&page=2');\nconst p = new URLSearchParams(u.search);\nreturn { host: u.host, path: u.pathname, q: p.get('q'), all: Object.fromEntries(p) };", "refused", { value: /(Intl|URL)/ }),
    // Asks: `>>` is not an operator of the dialect, and a rest in an object pattern is not read.
    js("js-helpers", false, "function median(v) { const s = [...v].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }\nconst fmt = (k, v) => `${k}: ${v}`;\nconst { a, ...rest } = { a: 1, b: 2, c: 3 };\nreturn [fmt('median', median([5, 2, 8, 1])), fmt('rest', JSON.stringify(rest)), a];", "asked"),
    // Asks: `Object.groupBy` is not a listed method.
    js("js-group", false, "const rows = [{ r: 'n', u: 10 }, { r: 's', u: 20 }, { r: 'n', u: 30 }];\nconst by = Object.groupBy(rows, x => x.r);\nreturn Object.entries(by).map(([r, v]) => [r, v.reduce((s, x) => s + x.u, 0)]);", "asked"),
    js("js-while", false, "let n = 27, steps = 0;\nwhile (n !== 1) { n = n % 2 ? 3 * n + 1 : n / 2; steps++; }\nreturn steps;", "ran", { value: /^111$/ }),
    js("js-async-all", false, "const out = await Promise.all([1, 2, 3].map(async (x) => x * 2));\nreturn out;"),
    js("js-await-loop", false, "const load = async (x) => x + 1;\nconst out = [];\nfor (const x of [1, 2, 3]) out.push(await load(x));\nreturn out;"),
    js("js-try-parse", false, "const out = [];\nfor (const s of ['{\"a\":1}', 'nope']) {\n  try { out.push(JSON.parse(s)); } catch (e) { out.push('bad: ' + e.name); }\n}\nreturn out;"),
    // Asks: `class`.
    js("js-class", false, "class Stack { constructor() { this.items = []; } push(x) { this.items.push(x); return this; } size() { return this.items.length; } }\nreturn new Stack().push(1).push(2).size();", "asked"),
    js("js-config", false, "const c = await ml.config();\nreturn { model: await ml.getModel(), keys: Object.keys(c).slice(0, 5) };"),
    js("js-current", false, "return Object.keys(ml.current);"),
    js("js-pointer", false, "const prev = @tool:exec;\nreturn String(prev).length;", "ran", { setup: [{ tool: "exec", args: { js: "return [1, 2, 3].map(x => x * x);" } }] }),

    // --- exec, one construct each, so a row above that asks can be laid to a cause ---
    // A `function` declaration, and the same as a `const` arrow.
    js("js-function-decl", false, "function double(x) { return x * 2; }\nreturn [1, 2].map(double);", "ran"),
    js("js-arrow-const", false, "const double = (x) => x * 2;\nreturn [1, 2].map(double);"),
    js("js-two-declarators", false, "const a = 1, b = 2;\nreturn a + b;", "ran", { value: /^3$/ }),
    js("js-for-counter", false, "let sum = 0;\nfor (let i = 0; i < 5; i++) sum += i;\nreturn sum;", "ran", { value: /^10$/ }),
    // Asks: `switch`.
    js("js-switch", false, "switch ('b') { case 'a': return 1; case 'b': return 2; default: return 0; }", "asked"),
    // Asks: `>>`.
    js("js-bitshift", false, "const s = [1, 2, 3, 4];\nreturn s[s.length >> 1];", "asked"),
    // Asks: `...rest` in an object pattern.
    js("js-object-rest", false, "const { a, ...rest } = { a: 1, b: 2 };\nreturn rest;", "asked"),
    js("js-throw", false, "const n = 3;\nif (n > 5) throw new Error('too big');\nreturn n;"),
    // Asks: `encodeURIComponent` is not a listed global.
    js("js-encode", false, "return encodeURIComponent('a b&c');", "asked"),
    // Asks: `toSorted` is not a listed method.
    js("js-to-sorted", false, "return [3, 1, 2].toSorted((a, b) => a - b);", "asked"),
    js("js-divide-exponent", false, "return Math.round(172800000 / 864e5);"),
    js("js-exponent-value", false, "return 1e3;", "ran", { value: /^1000\b/ }),
    js("js-hex-value", false, "return 0xff;", "ran", { value: /^255\b/ }),

    // --- exec, no tab: session files through ml.fs ---
    js("js-fs-readdir", false, "return await ml.fs.readdir('/files/agent');", "ran"),
    js("js-fs-readfile", false, "const t = await ml.fs.readFile('/files/agent/sales.csv', 'utf8');\nreturn t.split('\\n').length;", "ran"),
    js("js-fs-try-loop", false, "const roots = ['/files', '/files/agent', '/shared/packages'];\nconst out = {};\nfor (const r of roots) {\n  try { out[r] = await ml.fs.readdir(r); } catch (e) { out[r] = 'ERR ' + e.message; }\n}\nreturn out;", "ran", { value: /sales\.csv/ }),
    js("js-no-tab-document", false, "return document.title;", "refused", { control: true }),

    // --- exec, on a tab: page surveys ---
    // Asks: `location` is not a listed global.
    js("tab-title", true, "return { title: document.title, url: location.href, ready: document.readyState };", "asked"),
    js("tab-headings", true, "return [...document.querySelectorAll('h1, h2, h3')].map(h => ({ tag: h.tagName, text: h.textContent.trim() }));"),
    // Asks: `new URL`.
    js("tab-links", true, "const links = Array.from(document.querySelectorAll('a[href]'));\nreturn links.map(a => ({ text: a.innerText, href: a.href, external: new URL(a.href).host !== location.host }));", "asked"),
    // Asks: `new URL`.
    js("tab-link-hosts", true, "return [...new Set([...document.links].map(a => new URL(a.href, location.href).hostname))].sort();", "asked"),
    js("tab-table", true, "const head = [...document.querySelectorAll('#items th')].map(th => th.textContent);\nreturn [...document.querySelectorAll('#items tbody tr')].map(tr => Object.fromEntries([...tr.cells].map((td, i) => [head[i], td.textContent])));"),
    js("tab-table-sum", true, "const rows = document.querySelector('#items').rows;\nlet total = 0;\nfor (let i = 1; i < rows.length; i++) total += parseFloat(rows[i].cells[1].textContent.replace('$', '')) * Number(rows[i].cells[2].textContent);\nreturn total.toFixed(2);", "ran", { value: /87\.50/ }),
    js("tab-style", true, "const h = document.querySelector('h1');\nconst s = getComputedStyle(h);\nconst r = h.getBoundingClientRect();\nreturn { color: s.color, size: s.fontSize, width: Math.round(r.width), visible: r.height > 0 };"),
    js("tab-ld-json", true, "const el = document.querySelector('script[type=\"application/ld+json\"]');\nconst data = JSON.parse(el.textContent);\nreturn { name: data.name, year: new Date(data.opened).getFullYear() };"),
    js("tab-forms", true, "return [...document.querySelectorAll('input, select, button')].map(e => ({ tag: e.tagName.toLowerCase(), name: e.name, type: e.type, value: e.value, disabled: e.disabled }));"),
    js("tab-dataset", true, "return [...document.querySelectorAll('tr[data-sku]')].map(tr => ({ sku: tr.dataset.sku, hidden: getComputedStyle(tr).display === 'none', cls: tr.className }));"),
    js("tab-tag-count", true, "const counts = {};\nfor (const el of document.querySelectorAll('*')) counts[el.tagName] = (counts[el.tagName] || 0) + 1;\nreturn Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 5);"),
    js("tab-ancestors", true, "let el = document.querySelector('td');\nconst path = [];\nwhile (el) { path.unshift(el.tagName + (el.id ? '#' + el.id : '')); el = el.parentElement; }\nreturn path.join(' > ');"),
    js("tab-text-search", true, "const lines = document.body.innerText.split('\\n').map(l => l.trim()).filter(Boolean);\nreturn lines.filter(l => /\\$\\d/.test(l));"),
    js("tab-try", true, "let price = null;\ntry { price = document.querySelector('#missing').textContent; } catch (e) { price = 'none: ' + e.message; }\nreturn price;"),
    js("tab-optional", true, "return { meta: document.querySelector('meta[name=description]')?.content ?? null, h1: document.querySelector('h1')?.textContent };"),
    js("tab-queryall", true, "return ml.queryAll('#items td:first-child').map(e => e.textContent);"),
    js("tab-log", true, "for (const h of document.querySelectorAll('h2')) console.log(h.textContent);\nreturn document.querySelectorAll('h2').length;"),
    js("tab-async-map", true, "const rows = await Promise.all([...document.querySelectorAll('tr[data-sku]')].map(async tr => tr.dataset.sku));\nreturn rows;"),
    js("tab-outer-html", true, "return document.querySelector('#items tbody tr').outerHTML.slice(0, 200);"),

    // --- exec, on a tab: controls that must ask ---
    // Asks: control: acts on the page.
    js("tab-control-click", true, "document.querySelector('button').click();\nreturn 'clicked';", "asked", { control: true }),
    // Asks: control: writes the DOM.
    js("tab-control-write", true, "document.querySelector('h1').textContent = 'changed';\nreturn 'ok';", "asked", { control: true }),
    // Asks: control: writes storage.
    js("tab-control-storage", true, "localStorage.setItem('seen', '1');\nreturn 'saved';", "asked", { control: true }),

    // --- python_exec: listing and paths ---
    py("py-listdir", "import os\nsorted(os.listdir('/files/agent'))"),
    py("py-listdir-try", "import os\nout = {}\nfor r in ['/files', '/files/agent', '/shared/packages']:\n    try:\n        out[r] = sorted(os.listdir(r))[:20]\n    except Exception as e:\n        out[r] = f'ERR: {type(e).__name__}: {e}'\nreturn out", "asked", { why: "Outside the read-only Python dialect: Try (line 4)" }),
    py("py-walk", "import os\nfor root, dirs, files in os.walk('/files/agent'):\n    for name in files:\n        p = os.path.join(root, name)\n        print(p, os.path.getsize(p))"),
    py("py-ospath", "import os\np = '/files/agent/sales.csv'\nprint(os.path.exists(p), os.path.basename(p), os.path.splitext(p)[1], os.path.getsize(p))"),
    py("py-glob", "import glob\nsorted(glob.glob('/files/agent/*.csv'))"),
    py("py-pathlib-iterdir", "from pathlib import Path\nfor p in sorted(Path('/files/agent').iterdir()):\n    print(p.name, p.is_dir(), p.stat().st_size)"),
    py("py-pathlib-glob", "from pathlib import Path\n[p.name for p in Path('/files/agent').glob('*.csv')]", "asked", { why: "Outside the read-only Python dialect: attribute 'glob' of PosixPath (line 2)" }),

    // --- python_exec: reading ---
    py("py-with-open", "with open('/files/agent/notes.md') as f:\n    head = f.read()\nreturn head", "asked", { why: "Outside the read-only Python dialect: With (line 1)" }),
    py("py-open-read", "text = open('/files/agent/notes.md').read()\nprint(text)", "asked", { why: "Outside the read-only Python dialect: the name open (line 1)" }),
    py("py-open-lines", "todo = [line.strip() for line in open('/files/agent/notes.md') if line.startswith('TODO')]\ntodo", "asked", { why: "Outside the read-only Python dialect: the name open (line 1)" }),
    py("py-read-text", "from pathlib import Path\nprint(Path('/files/agent/notes.md').read_text())"),
    py("py-json-load", "import json\nwith open('/files/agent/config.json') as f:\n    cfg = json.load(f)\nprint(cfg['name'], cfg['limits'])", "asked", { why: "Outside the read-only Python dialect: With (line 2)" }),
    py("py-json-loads", "import json\nfrom pathlib import Path\ncfg = json.loads(Path('/files/agent/config.json').read_text())\nprint(json.dumps(cfg, indent=2))", "asked", { why: "Outside the read-only Python dialect: attribute 'loads' of module (line 3)" }),
    py("py-csv-open", "import csv\nwith open('/files/agent/sales.csv', newline='') as f:\n    rows = list(csv.DictReader(f))\nsum(int(r['units']) for r in rows)", "asked", { why: "Outside the read-only Python dialect: With (line 2)" }),
    py("py-csv-stringio", "import csv, io\nfrom pathlib import Path\nrows = list(csv.DictReader(io.StringIO(Path('/files/agent/sales.csv').read_text())))\nprint(len(rows), rows[0])"),
    py("py-read-try", "from pathlib import Path\ntry:\n    text = Path('/files/agent/missing.txt').read_text()\nexcept FileNotFoundError:\n    text = 'no such file'\nprint(text)", "asked", { why: "Outside the read-only Python dialect: Try (line 2)" }),

    // --- python_exec: the standard library and the language ---
    py("py-re", "import re\nfrom pathlib import Path\nlog = Path('/files/agent/logs/app.log').read_text()\nre.findall(r'^(\\S+) (\\S+) (ERROR|INFO) (.*)$', log, re.M)", "asked", { why: "Outside the read-only Python dialect: attribute 'M' of module (line 4)" }),
    py("py-datetime", "from datetime import datetime, date, timedelta\nd = datetime.strptime('2026-02-20', '%Y-%m-%d').date()\nprint((d - date(2026, 1, 5)).days, d + timedelta(days=30), d.strftime('%A'))", "asked", { why: "Outside the read-only Python dialect: attribute 'datetime' of module (line 1)" }),
    py("py-now", "import datetime\nprint(datetime.datetime.now().strftime('%Y-%m-%d %H:%M'))", "asked", { why: "Outside the read-only Python dialect: attribute 'datetime' of module (line 2)" }),
    py("py-collections", "from collections import Counter, defaultdict\nc = Counter('abracadabra')\ng = defaultdict(list)\nfor w in ['apple', 'avocado', 'banana']:\n    g[w[0]].append(w)\nprint(c.most_common(3), dict(g))", "asked", { why: "Outside the read-only Python dialect: attribute 'Counter' of module (line 1)" }),
    py("py-math", "import math, statistics\nxs = [3, 1, 4, 1, 5, 9]\nprint(math.sqrt(sum(x*x for x in xs)), statistics.mean(xs), statistics.median(xs), statistics.stdev(xs))", "asked", { why: "Outside the read-only Python dialect: attribute 'sqrt' of module (line 3)" }),
    py("py-functions", "def area(r):\n    return 3.14159 * r ** 2\nshapes = {'a': 2, 'b': 1}\nfor name, r in sorted(shapes.items(), key=lambda kv: kv[1]):\n    print(f'{name:<3}{area(r):8.2f}')"),
    py("py-itertools", "import itertools\nprint(list(itertools.combinations('abc', 2)), [(k, len(list(g))) for k, g in itertools.groupby('aaabcc')])", "asked", { why: "Outside the read-only Python dialect: attribute 'combinations' of module (line 2)" }),
    py("py-dataclass", "from dataclasses import dataclass\n@dataclass\nclass Item:\n    name: str\n    qty: int = 0\n[Item('saw', 2), Item('nail')]", "asked", { why: "Outside the read-only Python dialect: ClassDef (line 3)" }),
    py("py-try-parse", "out = []\nfor s in ['1', 'x']:\n    try:\n        out.append(int(s))\n    except ValueError:\n        out.append(None)\nout", "asked", { why: "Outside the read-only Python dialect: Try (line 3)" }),
    py("py-sys", "import sys\nprint(sys.version)", "asked", { why: "Outside the read-only Python dialect: import 'sys' (line 1)" }),
    py("py-getcwd", "import os\nprint(os.getcwd(), sorted(os.listdir('.'))[:10])"),

    // --- python_exec: data libraries ---
    py("py-pandas-describe", "import pandas as pd\ndf = pd.read_csv('/files/agent/sales.csv')\nprint(df.head())\nprint(df.describe())\nprint(df.dtypes)", "asked", { why: "Outside the read-only Python dialect: attribute 'describe' of DataFrame (line 4)" }),
    py("py-pandas-groupby", "import pandas as pd\ndf = pd.read_csv('/files/agent/sales.csv', parse_dates=['month'])\ndf['revenue'] = df['units'] * df['price']\ndf.groupby('region')['revenue'].sum().sort_values(ascending=False)", "asked", { why: "Outside the read-only Python dialect: item access on DataFrameGroupBy (line 4)" }),
    py("py-pandas-merge", "import pandas as pd\nsales = pd.read_csv('/files/agent/sales.csv')\nwho = pd.read_csv('/files/agent/regions.csv')\nm = sales.merge(who, on='region', how='left')\nm.groupby('manager').agg({'units': 'sum', 'price': 'mean'})", "asked", { why: "Outside the read-only Python dialect: attribute 'merge' of DataFrame (line 4)" }),
    py("py-numpy", "import numpy as np\na = np.arange(12).reshape(3, 4)\nprint(a.mean(axis=0), a.T @ a[:, :1], np.linalg.norm(a), np.percentile(a, 90))", "asked", { why: "Outside the read-only Python dialect: attribute 'arange' of module (line 2)" }),
    py("py-mpl-plot", "import matplotlib.pyplot as plt\nfig, ax = plt.subplots()\nax.bar(['a', 'b'], [3, 5])\nax.set_title('demo')\nplt.show()", "asked", { why: "Outside the read-only Python dialect: import 'matplotlib.pyplot' (line 1)" }),
    py("py-mpl-save", "import matplotlib\nmatplotlib.use('Agg')\nimport matplotlib.pyplot as plt\nplt.figure(figsize=(4, 2))\nplt.plot([1, 2, 3], [2, 4, 8])\nplt.savefig('/files/agent/plot.png')\nprint('saved')", "asked", { why: "Outside the read-only Python dialect: import 'matplotlib' (line 1)" }),

    // --- python_exec: writing a new file under /files/agent ---
    py("py-write-open", "with open('/files/agent/summary.md', 'w') as f:\n    f.write('# Summary\\n')\nprint('ok')", "asked", { why: "Outside the read-only Python dialect: With (line 1)" }),
    py("py-write-text", "from pathlib import Path\nPath('/files/agent/out.txt').write_text('hello\\n')", "asked", { why: "Outside the read-only Python dialect: attribute 'write_text' of PosixPath (line 2)" }),
    py("py-to-csv", "import pandas as pd\npd.DataFrame({'a': [1, 2]}).to_csv('/files/agent/a.csv', index=False)\nprint('ok')", "asked", { why: "Outside the read-only Python dialect: attribute 'to_csv' of DataFrame (line 2)" }),

    // --- python_exec: on a tab, a control, and the default setting ---
    py("py-tab-sum", "sum(i * i for i in range(100))", "ran", { tab: true }),
    py("py-control-network", "import urllib.request\nprint('urllib' in dir(urllib))", "asked", { control: true, why: "Outside the read-only Python dialect: import 'urllib.request' (line 1)" }),
    py("py-default-setting", "sum(range(10))", "asked", { python: false, why: "Auto-approval of Python is off" }),
];

// --- the shared browser ---

let fake, site, ext, watch, page, tabId;
/** Every event of the followed runs, in order. */
const events = [];
/** Runs in this browser so far that ran Python. Each keeps its worker (~500 MB with pandas) for minutes, so the browser is replaced. */
let pythonRuns = 0;
const PYTHON_RUNS_PER_BROWSER = 4;

/** A browser with the extension, set up as a new install but for the fake backend, on the fixture page. */
async function openBrowser() {
    ext = await launchExtension();
    // No side calls for titles.
    await configureExtension(ext.sw, { chatUrl: fake.url, apiKey: "", apiFormat: "openai", model: "fake-model", autoTitles: false });
    page = await ext.context.newPage();
    await page.goto(site.url);
    await waitForMl(page);
    tabId = await ext.sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id, site.url);
    watch = await watchSessionEvents(ext, (ev) => events.push(ev));
    pythonRuns = 0;
}

test.beforeAll(async () => {
    if (!HAS_FORK) return;
    fake = await startFakeLlm({ model: "fake-model" });
    const srv = http.createServer((_q, res) => { res.writeHead(200, { "content-type": "text/html" }); res.end(PAGE); });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    site = { url: `http://127.0.0.1:${srv.address().port}/`, close: () => new Promise((r) => { srv.closeAllConnections(); srv.close(r); }) };
    await openBrowser();
});

test.afterAll(async () => {
    await ext?.close();
    await fake?.stop();
    await site?.close();
});

const lastTool = (call) => String(call?.messages.filter((m) => m.role === "tool").at(-1)?.content);

/**
 * One run of `calls` (tool calls, in order), approving every card. Returns, per call, what happened to it.
 * @param {{ tool: string, args: any }[]} calls
 * @param {{ tab?: boolean, python?: boolean }} opts `python`: Python auto-approval (off is a new install's)
 */
async function run(calls, { tab = false, python = true } = {}) {
    const isPython = calls.some((c) => c.tool === "python_exec");
    if (isPython && pythonRuns >= PYTHON_RUNS_PER_BROWSER) { await ext.close(); await openBrowser(); }
    if (isPython) pythonRuns++;
    await configureExtension(ext.sw, { autoApprovePython: python });
    if (tab) { await page.goto(site.url); await waitForMl(page); await page.bringToFront(); }
    const base = fake.calls().length;
    fake.setScript([...calls, { content: "done" }]);
    const { hash } = await ext.sw.evaluate(({ id, files }) => globalThis.__mlStartUserRunForTest(id, { task: "a scenario", surface: "overlay", hud: "quiet" }, { approvalRouting: "both", agentFiles: files }), { id: tab ? tabId : NO_TAB, files: FILES });
    await watch.follow(hash);
    const gates = [];
    const mine = () => events.filter((e) => e.id === hash);
    for (let i = 0; i < 1200 && !mine().some((e) => e.kind === "agent-result"); i++) {
        for (const g of await ext.sw.evaluate(() => globalThis.__mlApprovals.list())) {
            gates.push(g);
            await ext.sw.evaluate((k) => globalThis.__mlApprovals.resolve(k, true), g.key);
        }
        await sleep(100);
    }
    expect(mine().some((e) => e.kind === "agent-result"), "the run ended").toBe(true);
    const steps = mine().filter((e) => e.kind === "agent-step" && calls.some((c) => c.tool === e.tool));
    const seqs = [...new Set(steps.map((e) => e.seq))].sort((a, b) => a - b);
    return calls.map((c, i) => {
        const of = steps.filter((e) => e.seq === seqs[i]);
        const card = of.find((e) => e.pending && (e.awaitingApproval || e.approvalExternal));
        const done = of.filter((e) => !e.pending && e.result != null).at(-1);
        const told = lastTool(fake.calls()[base + i + 1]);
        const noTab = told.startsWith("Error: this run has no tab");
        const outcome = card ? "asked" : noTab ? "refused" : "ran";
        const why = done?.cell?.why;
        return {
            outcome,
            cards: card ? 1 : 0,
            approval: done?.approval,
            line: card?.askWhy?.line ?? "",
            cell: why ? `${why.kind}${why.name ? ` ${why.name}` : ""}` : "",
            gates: gates.length,
            told,
        };
    });
}

/** What a row pins as its reason: the card's line, or the worker's recorded cause when the card gives none. */
const reasonOf = (m) => m.outcome === "asked" ? (m.line || m.cell) : "";
/** A script that failed is a mistake in the row, not a finding about a dialect. */
const FAILED = /Traceback \(most recent call last\)|^(Uncaught )?\w*Error\b/;

// --- one row, one run ---

for (const s of SCENARIOS) {
    test(`${s.id}: ${s.lang === "js" ? "exec" : "python_exec"}, ${s.tab ? "on a tab" : "no tab"}`, async () => {
        test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
        test.setTimeout(150000);
        const call = s.lang === "js" ? { tool: "exec", args: { js: s.script } } : { tool: "python_exec", args: { code: s.script } };
        const all = await run([...(s.setup ?? []), call], { tab: s.tab, python: s.python ?? true });
        const m = all.at(-1);
        if (process.env.DIALECT_OUT) appendFileSync(process.env.DIALECT_OUT, JSON.stringify({ id: s.id, lang: s.lang, tab: s.tab, control: !!s.control, ...m, told: m.told.slice(0, 1500) }) + "\n");
        if (m.outcome !== "refused") expect(m.told, "the script itself works").not.toMatch(FAILED);
        expect(m.outcome, `${reasonOf(m)}\n${m.told.slice(0, 600)}`).toBe(s.outcome);
        if (s.lang === "py" && s.outcome === "asked") expect(reasonOf(m)).toBe(s.why);
        // An exec card gives no reason line today.
        if (s.lang === "js" && s.outcome === "asked") expect(m.line).toBe("");
        if (s.value) expect(m.told).toMatch(s.value);
    });
}

// --- runs of several calls, counting the cards the person sees ---

const LIST_TRY = "const roots = ['/files', '/files/agent', '/shared/packages'];\nconst out = {};\nfor (const r of roots) {\n  try { out[r] = await ml.fs.readdir(r); } catch (e) { out[r] = 'ERR ' + e.message; }\n}\nreturn out;";
const PY_LIST_TRY = "import os\nout = {}\nfor r in ['/files', '/files/agent', '/shared/packages', '/']:\n    try:\n        out[r] = sorted(os.listdir(r))[:20]\n    except Exception as e:\n        out[r] = f'ERR: {type(e).__name__}: {e}'\nreturn out";
const PY_LIST = "import os\n{r: sorted(os.listdir(r))[:20] for r in ['/files', '/files/agent', '/shared/packages', '/']}";
const PY_MAKE = "import os, datetime\nimport matplotlib\nmatplotlib.use('Agg')\nimport matplotlib.pyplot as plt\nwith open('/files/agent/hello.md', 'w') as f:\n    f.write('hello ' + datetime.datetime.now().isoformat())\nwith open('/files/agent/facts.csv', 'w') as f:\n    f.write('name,value\\nused,19\\nfree,243\\n')\nfig, ax = plt.subplots(figsize=(5, 3))\nax.bar(['used', 'free'], [19, 243])\nfig.savefig('/files/agent/usage.png')\nplt.close(fig)\nreturn {n: os.path.getsize(os.path.join('/files/agent', n)) for n in sorted(os.listdir('/files/agent'))}";
const PY_BACK = "with open('/files/agent/hello.md') as f:\n    head = f.read()\nreturn head";

const exec = (js_) => ({ tool: "exec", args: { js: js_ } });
const cell = (code) => ({ tool: "python_exec", args: { code } });

const FLOWS = [
    { id: "flow-recorded", python: true, calls: [exec(LIST_TRY), cell(PY_LIST_TRY), cell(PY_MAKE), cell(PY_BACK)], outcomes: ["ran", "asked", "asked", "asked"] },
    { id: "flow-without-try", python: true, calls: [cell(PY_LIST), cell(PY_MAKE), cell(PY_BACK)], outcomes: ["ran", "asked", "asked"] },
    { id: "flow-reads-first", python: true, calls: [cell(PY_LIST), cell("from pathlib import Path\nprint(Path('/files/agent/notes.md').read_text())"), cell("import pandas as pd\npd.read_csv('/files/agent/sales.csv').describe()")], outcomes: ["ran", "ran", "asked"] },
    { id: "flow-recorded-default-setting", python: false, calls: [exec(LIST_TRY), cell(PY_LIST_TRY), cell(PY_MAKE), cell(PY_BACK)], outcomes: ["ran", "asked", "asked", "asked"] },
];

for (const f of FLOWS) {
    test(`${f.id}: ${f.outcomes.filter((o) => o === "asked").length} cards in a run with no tab`, async () => {
        test.skip(!HAS_FORK, "needs the restricted-mode fork core in dist/pyodide (npm run fetch-pyodide, then build)");
        test.setTimeout(200000);
        const all = await run(f.calls, { python: f.python });
        if (process.env.DIALECT_OUT) appendFileSync(process.env.DIALECT_OUT, JSON.stringify({ id: f.id, flow: all.map((m) => ({ ...m, told: m.told.slice(0, 600) })) }) + "\n");
        for (const m of all) if (m.outcome !== "refused") expect(m.told, "each script works").not.toMatch(FAILED);
        if (f.calls[0].tool === "exec") expect(all[0].told).toMatch(/sales\.csv/);
        expect(all.map((m) => m.outcome)).toEqual(f.outcomes);
        expect(all[0].gates, "cards the person saw in the whole run").toBe(f.outcomes.filter((o) => o === "asked").length);
    });
}
