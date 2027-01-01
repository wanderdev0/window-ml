// green-text.spec.mjs — GREEN WORDS ARE READABLE IN THE LIGHT THEME, and the dark theme keeps its green. `--ok` is the
// colour of icons, dots and fills; as small text on a light surface it is near 3:1. Words take `--ok-text`. Each row is a
// real class nesting under the real stylesheets, its colour composited against every background under it, at rest and,
// where the row has one, hovered.
//
// No extension, no build: a page with the stylesheets, so it runs in a second.
import { test, expect } from "./fake-log-fixture.mjs";
import { chromium } from "playwright";
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(f, "utf8");
const SHEETS = {
    panel: ["src/sidebar/sidebar.css", "src/chat/chat.css", "src/sidebar/page-kit.css"].map(read).join("\n"),
    popup: read("src/sidebar/switch.css") + read("src/popup.html").match(/<style>([^]*?)<\/style>/)[1],
};
// The corner card's light acrylic (shell.ts, `rgba(250, 250, 252, .72)`) over a white web page: its document is
// transparent, so this is what its words lie on.
const CARD_BASE = { light: "rgb(251, 251, 253)", dark: "rgb(30, 31, 36)" };

const appr = (cls, word) => `<div class="astep-approve ask"><div class="appr-row"><button class="appr-btn ${cls}">${word}</button></div></div>`;
const cardFoot = (cls, word) => `<div class="card-app"><div class="card-foot card-foot-appr"><div class="card-foot-row"><button class="appr-btn ${cls}">${word}</button></div></div></div>`;
const modelRow = (cls) => `<div class="cmp-model-menu" style="position:static"><div class="cmp-model-row${cls}"><span class="cmp-model-row-name">qwen3:14b</span><span class="cmp-model-tag ollama">ollama</span></div></div>`;

/** `find` is the element whose words are measured; `hover` is what the pointer goes over for a second measurement;
 *  `floor` is the ratio it must reach in light, 4.5 unless the row says. */
const ROWS = [
    { name: "popup status line", sheet: "popup", find: ".pm-status", html: `<div class="pm-status ok">Connected.</div>` },
    { name: "popup Allowed pill", sheet: "popup", find: ".st-pill", html: `<div class="pm-card"><div class="st-id"><span class="st-pill ok"><i></i>Allowed</span></div></div>` },
    { name: "popup connection address", sheet: "popup", find: ".sv-v", hover: ".sv-row", html: `<button class="sv-row"><span class="sv-t">Connection</span><span class="sv-v ok">localhost:3000</span></button>` },
    { name: "page badge", find: ".badge", html: `<div class="card"><header><span class="badge ok">correct</span></header></div>` },
    { name: "timeline live button", find: ".rc-scrub-live", hover: ".rc-scrub-live", html: `<button class="rc-scrub-live on">live</button>` },
    { name: "approval mark on a step", find: ".appr", hover: ".astep-head", html: `<div class="astep tool"><button class="astep-head"><span class="appr yes">approved</span></button></div>` },
    { name: "approval mark on a panel surface", find: ".appr", html: `<div style="background:var(--panel)"><span class="appr yes">approved</span></div>` },
    { name: "model tag", find: ".cmp-model-tag", hover: ".cmp-model-row", html: modelRow("") },
    { name: "model tag, selected row", find: ".cmp-model-tag", html: modelRow(" sel") },
    { name: "settings granted", find: ".perm-ok", html: `<div class="settings"><div class="set-hint"><span class="perm-ok">Granted.</span></div></div>` },
    { name: "policy allows chip", find: ".pol-allow", html: `<div class="pol-row"><span class="pol-effect pol-allow">allows</span></div>` },
    { name: "rule allow word", find: ".rule-allow", html: `<div class="rulec"><div class="rule-head"><span class="rule-effect rule-allow">allow</span></div></div>` },
    // The toolbar is faded until pointed at or focused, and the word is drawn only after a click in it.
    { name: "code toolbar flash", find: ".code-tools-flash", hover: ".code-block", hoverOnly: true, html: `<div class="code-block" style="background:var(--hljs-bg);height:40px"><div class="code-tools"><span class="code-tools-flash">copied</span></div></div>` },
    // A diff's "+": one glyph, on its row's green tint, which lies on the canvas or on a panel surface. It is drawn at
    // opacity .8 (`.dsign`), so it is held to the 3:1 of a glyph (`floor`), not to the words' 4.5:1.
    ...["dline", "scell"].flatMap((k) => [["white", "--bg"], ["the panel surface", "--panel"]].map(([where, token]) => (
        { name: `added sign (.${k}-add) over ${where}`, floor: 3, find: ".dsign", html: `<div style="background:var(${token})"><div class="${k} ${k}-add"><span class="dsign">+</span></div></div>` }))),
    { name: "diff added count", find: ".r-diff-add", html: `<div class="r-diff"><div class="r-diff-head"><span class="r-diff-stat"><b class="r-diff-add">+12</b></span></div></div>` },
    { name: "pairing scan confirmed", find: ".pair-checked", html: `<div class="pair-card pair-box"><p class="pair-p pair-checked">Scanned: the keys match.</p></div>` },
    { name: "panel Keep button", find: ".appr-btn", hover: ".appr-btn", html: appr("yes remember", "Keep") },
    { name: "card Approve button", card: true, find: ".appr-btn", hover: ".appr-btn", html: cardFoot("yes", "Approve") },
    { name: "card Keep button", card: true, find: ".appr-btn", hover: ".appr-btn", html: cardFoot("yes remember", "Keep") },
];

/** The words' contrast against everything under them, their colour, and what `--ok` itself computes to there. */
function measure(page, find, base) {
    return page.evaluate(({ find, base }) => {
        const parse = (c) => {
            const m = c.match(/color\(srgb ([\d.e-]+) ([\d.e-]+) ([\d.e-]+)(?: \/ ([\d.]+))?\)/);
            if (m) return [m[1] * 255, m[2] * 255, m[3] * 255, m[4] == null ? 1 : +m[4]];
            const r = c.match(/rgba?\(([\d.]+),\s*([\d.]+),\s*([\d.]+)(?:,\s*([\d.]+))?\)/);
            if (r) return [+r[1], +r[2], +r[3], r[4] == null ? 1 : +r[4]];
            throw new Error(`unparsed colour ${c}`);
        };
        const over = (top, under) => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])).concat(1);
        const lum = ([r, g, b]) => {
            const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
            return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
        };
        const el = document.querySelector(find);
        const chain = [];
        for (let e = el; e; e = e.parentElement) chain.unshift(e);
        let bg = parse(base || "rgb(255, 255, 255)"), alpha = 1;
        for (const e of chain) {
            const cs = getComputedStyle(e);
            bg = over(parse(cs.backgroundColor), bg);
            alpha *= +cs.opacity;
        }
        const fg = parse(getComputedStyle(el).color);
        const seen = over([fg[0], fg[1], fg[2], fg[3] * alpha], bg);
        const [hi, lo] = [lum(seen), lum(bg)].sort((x, y) => y - x);
        const probe = el.appendChild(document.createElement("i"));
        probe.style.color = "var(--ok)";
        const ok = getComputedStyle(probe).color;
        probe.remove();
        const hex = (c) => "#" + c.slice(0, 3).map((v) => Math.round(v).toString(16).padStart(2, "0")).join("");
        return { ratio: +((hi + 0.05) / (lo + 0.05)).toFixed(2), color: getComputedStyle(el).color, ok, fg: hex(fg), bg: hex(bg) };
    }, { find, base });
}

async function show(page, row, theme) {
    await page.mouse.move(790, 590);
    await page.setContent(`<!doctype html><html data-theme="${theme}"${row.card ? ' data-surface="card"' : ""}><head><style>${SHEETS[row.sheet ?? "panel"]}
*, *::before, *::after { transition: none !important; animation: none !important; }</style></head><body>${row.html}</body></html>`);
}

/** Runs `check` on every row at rest and, where it has one, hovered. */
async function everyRow(theme, check) {
    const browser = await chromium.launch({ channel: "chromium" });
    try {
        const page = await browser.newPage();
        await page.setViewportSize({ width: 800, height: 600 });
        for (const row of ROWS) {
            await show(page, row, theme);
            const base = row.card ? CARD_BASE[theme] : "";
            if (!row.hoverOnly) check(`${row.name}, at rest`, await measure(page, row.find, base), row);
            if (!row.hover) continue;
            await page.hover(row.hover);
            check(`${row.name}, hovered`, await measure(page, row.find, base), row);
        }
    } finally {
        await browser.close();
    }
}

// --- green words by theme ---

test("light: green words read at 4.5:1 or better on their backgrounds, the diff signs at 3:1", async () => {
    const seen = [];
    await everyRow("light", (name, m, { floor = 4.5 }) => seen.push({ name, floor, ...m }));
    if (process.env.GREEN_TABLE) console.log(seen.map((s) => `${s.name} | ${s.fg} on ${s.bg} | ${s.ratio}`).join("\n"));
    expect(seen.filter((s) => s.ratio < s.floor).map((s) => `${s.name}: ${s.ratio} (${s.fg} on ${s.bg})`)).toEqual([]);
});

test("dark: every green word is still exactly --ok", async () => {
    let n = 0;
    await everyRow("dark", (name, m) => { n++; expect(m.color, name).toBe(m.ok); });
    expect(n).toBeGreaterThan(ROWS.length);
});

// --- a colour theme that sets --ok on the root (prefs.ts) ---

test("an inline --ok on the root moves --ok-text with it, darkened in light only", async () => {
    const browser = await chromium.launch({ channel: "chromium" });
    try {
        const page = await browser.newPage();
        const row = ROWS.find((r) => r.name === "settings granted");
        for (const [theme, want] of [["dark", "rgb(0, 100, 200)"], ["light", "color(srgb 0 0.258824 0.517647)"]]) {
            await show(page, row, theme);
            await page.evaluate(() => document.documentElement.style.setProperty("--ok", "rgb(0, 100, 200)"));
            expect((await measure(page, row.find, "")).color, theme).toBe(want);
        }
    } finally {
        await browser.close();
    }
});
