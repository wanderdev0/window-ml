import { test } from "node:test";
import assert from "node:assert";
// verbatim: render-panel.tsx:1189-1196 (scrollerY) and transcript-window.tsx:79-85 (scrollerOf)
globalThis.document = { scrollingElement: { id: "doc" } };
function scrollerY(from) {
    for (let el = from.parentElement; el; el = el.parentElement) {
        if (el.scrollHeight <= el.clientHeight + 1) continue;
        const ov = typeof getComputedStyle === "function" ? getComputedStyle(el).overflowY : "auto";
        if (ov === "auto" || ov === "scroll") return el;
    }
    return document.scrollingElement ?? null;
}
function scrollerOf(el) {
    for (let p = el?.parentElement; p; p = p.parentElement) {
        const o = getComputedStyle(p).overflowY;
        if ((o === "auto" || o === "scroll") && p.scrollHeight > p.clientHeight) return p;
    }
    return null;
}
globalThis.getComputedStyle = (p) => ({ overflowY: p.ov });
const chain = (...ps) => { let parent = null; const out = []; for (const p of ps.reverse()) { const e = { ...p, parentElement: parent }; parent = e; out.unshift(e); } return out[0]; };
const leaf = (...ancestors) => { const top = chain(...ancestors); return { parentElement: top }; };
const cases = {
  "scrolling ancestor": () => leaf({ ov: "auto", scrollHeight: 900, clientHeight: 500, id: "S" }),
  "no scrolling ancestor": () => leaf({ ov: "visible", scrollHeight: 500, clientHeight: 500 }),
  "overflow 1px (scrollHeight=client+1)": () => leaf({ ov: "auto", scrollHeight: 501, clientHeight: 500, id: "S" }),
  "overflow 2px": () => leaf({ ov: "auto", scrollHeight: 502, clientHeight: 500, id: "S" }),
  "overflow:hidden with overflow": () => leaf({ ov: "hidden", scrollHeight: 900, clientHeight: 500 }),
  "overflow:overlay": () => leaf({ ov: "overlay", scrollHeight: 900, clientHeight: 500 }),
  "overflow auto but content fits (outer does scroll)": () => leaf({ ov: "auto", scrollHeight: 900, clientHeight: 500, id: "OUT" }, { ov: "auto", scrollHeight: 400, clientHeight: 400, id: "IN" }),
};
test("table", () => {
  const rows = [];
  for (const [n, f] of Object.entries(cases)) { const a = f(), b = f(); rows.push({ case: n, scrollerY: scrollerY(a)?.id ?? scrollerY(a), scrollerOf: scrollerOf(b)?.id ?? scrollerOf(b) }); }
  console.table(rows);
});
