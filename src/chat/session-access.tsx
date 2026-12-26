// session-access.tsx — the summary page's Access tab: which rules bind one session, as read-only rows.
//
// docs/spec/POLICIES.md, "The effective view". Pure drawing: the rows come in as props and nothing here reads a store,
// reaches `chrome` or decides anything. A label, a source and a broken rule's reason are text from outside (a person, a
// model, a script's error), so each is drawn through the marked readers (visible-text.tsx) and never in a tip.

import type { PolicyRow } from "../sw/sw-policy-view";
import { Disclosure } from "../sidebar/disclosure";
import { EffectChip, RowHead, WarnCard } from "../sidebar/settings/settings-row";
import { Code, cursorTipOn } from "../sidebar/ui-kit";
import { VisibleText } from "../sidebar/visible-text";

/** What a rule is about, in the person's words. A kind not listed here is shown by its own name. */
const ABOUT: Record<string, string> = { fetch: "web requests", sh: "commands", act: "clicks and typing", setting: "settings changes", page: "page tools", files: "files" };

/** Where a rule applies, as its row says it. */
const WHERE: Record<PolicyRow["layer"], string> = { session: "This session", global: "All sessions", default: "Built-in" };

/** One rule: its name, what it does and where, why it is broken, and its source folded away (open when `open`). */
function AccessRow({ row, open }: { row: PolicyRow; open?: boolean }) {
    const { entry, layer, consumer } = row;
    const files = consumer === "files";
    return (
        <div class="pol-row" data-policy-id={entry.id}>
            <RowHead name={<VisibleText text={entry.label} line />} chips={[
                <EffectChip effect={entry.effect} />,
                <span class="pol-tag">{ABOUT[consumer] ?? consumer}</span>,
                <span class="pol-tag">{WHERE[layer]}</span>,
                // The built-in rule is beaten by any stored one by design, so it never says so.
                !row.wins && layer !== "default" ? <span class="pol-tag" {...cursorTipOn("Where another policy also matches, that one decides.")}>overridden</span> : null,
            ]} />
            {entry.broken ? <WarnCard tone="red" title="Problem: this policy is broken">It may not be applied: <VisibleText text={entry.broken} line /></WarnCard> : null}
            <Disclosure label={files ? "Path" : "Code"} defaultOpen={open}>
                <Code text={entry.source} lang={files ? "text" : "javascript"} visible="prose" noLinks />
            </Disclosure>
        </div>
    );
}

/** A row's identity: every kind has its own built-in row under the same id, so the id alone does not tell them apart. */
const rowKey = (r: PolicyRow): string => `${r.consumer}:${r.layer}:${r.entry.id}`;

/** The list: this session's rules, then those of all sessions, then the built-in ones folded away. */
function AccessList({ rows }: { rows: PolicyRow[] }) {
    const of = (layer: PolicyRow["layer"]) => rows.filter((r) => r.layer === layer);
    const own = of("session"), builtin = of("default");
    return (
        <>
            {own.length ? null : <p class="sum-empty">This session has no policies of its own.</p>}
            {[...own, ...of("global")].map((r) => <AccessRow key={rowKey(r)} row={r} />)}
            {builtin.length
                ? <Disclosure label="Built-in policies" note={String(builtin.length)}>
                    <p class="set-hint">Always on. Your own policies come first.</p>
                    <div class="sum-access-list">{builtin.map((r) => <AccessRow key={rowKey(r)} row={r} />)}</div>
                </Disclosure>
                : <p class="sum-empty">Built-in policies still apply.</p>}
        </>
    );
}

/**
 * The Access tab of a session's summary page: its rules, read-only, or the one rule an address points at.
 * @group chat
 * @param rows the session's rows; undefined while they are being read, null when they cannot be known (never "none")
 * @param focus a rule's id: only that rule is drawn, its source open
 * @param onAll clears `focus`
 * @gallery full list {"rows":[{"consumer":"fetch","layer":"default","entry":{"id":"builtin","label":"Built-in: a fetch no rule matches asks","source":"(c) => false","effect":"ask"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"default","entry":{"id":"builtin","label":"Built-in: a call whose effects are inside what its placement bounds runs without asking","source":"(c) => c.effects ⊆ B(placement)","effect":"allow"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"fetch","layer":"global","entry":{"id":"g1","label":"Never reach tracker.example","source":"(c) => c.kind === \"fetch\" && (c.host === \"tracker.example\" || c.host.endsWith(\".tracker.example\") || c.host === \"metrics.tracker-cdn.example\")","effect":"deny"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"global","entry":{"id":"g2","label":"git -C /home/me/projects/a-very-long-folder-name/with/many/subfolders/and/no/spaces/anywhere status","source":"(c) => c.argv.join(\" \") === \"git -C /home/me/projects/a-very-long-folder-name/with/many/subfolders/and/no/spaces/anywhere status --porcelain=v2\"","effect":"allow"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"files","layer":"global","entry":{"id":"g3","label":"hide /home/me/proj/.env.local","source":"/home/me/proj/.env.local","effect":"hide"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"fetch","layer":"session","entry":{"id":"s1","label":"Read the Python documentation","source":"(c) => c.kind === \"fetch\" && c.host === \"docs.python.org\" && !c.credentials","effect":"allow"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"session","entry":{"id":"s2","label":"Ask before deleting anything in the project","source":"(c) => c.argv[0] === \"rm\"","effect":"ask"},"wins":true,"overrides":[],"overriddenBy":[]}]}
 * @gallery filtered to one rule {"rows":[{"consumer":"fetch","layer":"default","entry":{"id":"builtin","label":"Built-in: a fetch no rule matches asks","source":"(c) => false","effect":"ask"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"default","entry":{"id":"builtin","label":"Built-in: a call whose effects are inside what its placement bounds runs without asking","source":"(c) => c.effects ⊆ B(placement)","effect":"allow"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"fetch","layer":"global","entry":{"id":"g1","label":"Never reach tracker.example","source":"(c) => c.kind === \"fetch\" && (c.host === \"tracker.example\" || c.host.endsWith(\".tracker.example\") || c.host === \"metrics.tracker-cdn.example\")","effect":"deny"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"global","entry":{"id":"g2","label":"git -C /home/me/projects/a-very-long-folder-name/with/many/subfolders/and/no/spaces/anywhere status","source":"(c) => c.argv.join(\" \") === \"git -C /home/me/projects/a-very-long-folder-name/with/many/subfolders/and/no/spaces/anywhere status --porcelain=v2\"","effect":"allow"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"files","layer":"global","entry":{"id":"g3","label":"hide /home/me/proj/.env.local","source":"/home/me/proj/.env.local","effect":"hide"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"fetch","layer":"session","entry":{"id":"s1","label":"Read the Python documentation","source":"(c) => c.kind === \"fetch\" && c.host === \"docs.python.org\" && !c.credentials","effect":"allow"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"session","entry":{"id":"s2","label":"Ask before deleting anything in the project","source":"(c) => c.argv[0] === \"rm\"","effect":"ask"},"wins":true,"overrides":[],"overriddenBy":[]}],"focus":"g1"}
 * @gallery filtered rule was deleted {"rows":[{"consumer":"fetch","layer":"default","entry":{"id":"builtin","label":"Built-in: a fetch no rule matches asks","source":"(c) => false","effect":"ask"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"default","entry":{"id":"builtin","label":"Built-in: a call whose effects are inside what its placement bounds runs without asking","source":"(c) => c.effects ⊆ B(placement)","effect":"allow"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"fetch","layer":"global","entry":{"id":"g1","label":"Never reach tracker.example","source":"(c) => c.kind === \"fetch\" && (c.host === \"tracker.example\" || c.host.endsWith(\".tracker.example\") || c.host === \"metrics.tracker-cdn.example\")","effect":"deny"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"global","entry":{"id":"g2","label":"git -C /home/me/projects/a-very-long-folder-name/with/many/subfolders/and/no/spaces/anywhere status","source":"(c) => c.argv.join(\" \") === \"git -C /home/me/projects/a-very-long-folder-name/with/many/subfolders/and/no/spaces/anywhere status --porcelain=v2\"","effect":"allow"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"files","layer":"global","entry":{"id":"g3","label":"hide /home/me/proj/.env.local","source":"/home/me/proj/.env.local","effect":"hide"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"fetch","layer":"session","entry":{"id":"s1","label":"Read the Python documentation","source":"(c) => c.kind === \"fetch\" && c.host === \"docs.python.org\" && !c.credentials","effect":"allow"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"session","entry":{"id":"s2","label":"Ask before deleting anything in the project","source":"(c) => c.argv[0] === \"rm\"","effect":"ask"},"wins":true,"overrides":[],"overriddenBy":[]}],"focus":"gone"}
 * @gallery no rules of its own {"rows":[{"consumer":"fetch","layer":"default","entry":{"id":"builtin","label":"Built-in: a fetch no rule matches asks","source":"(c) => false","effect":"ask"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"default","entry":{"id":"builtin","label":"Built-in: a call whose effects are inside what its placement bounds runs without asking","source":"(c) => c.effects ⊆ B(placement)","effect":"allow"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"fetch","layer":"global","entry":{"id":"g1","label":"Never reach tracker.example","source":"(c) => c.kind === \"fetch\" && (c.host === \"tracker.example\" || c.host.endsWith(\".tracker.example\") || c.host === \"metrics.tracker-cdn.example\")","effect":"deny"},"wins":true,"overrides":[],"overriddenBy":[]},{"consumer":"sh","layer":"global","entry":{"id":"g2","label":"git -C /home/me/projects/a-very-long-folder-name/with/many/subfolders/and/no/spaces/anywhere status","source":"(c) => c.argv.join(\" \") === \"git -C /home/me/projects/a-very-long-folder-name/with/many/subfolders/and/no/spaces/anywhere status --porcelain=v2\"","effect":"allow"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"files","layer":"global","entry":{"id":"g3","label":"hide /home/me/proj/.env.local","source":"/home/me/proj/.env.local","effect":"hide"},"wins":true,"overrides":[],"overriddenBy":[]}]}
 * @gallery broken rule {"rows":[{"consumer":"fetch","layer":"default","entry":{"id":"builtin","label":"Built-in: a fetch no rule matches asks","source":"(c) => false","effect":"ask"},"wins":false,"overrides":[],"overriddenBy":[]},{"consumer":"fetch","layer":"session","entry":{"id":"s3","label":"Read the fare data","source":"(c) => c.uurl === \"https://example.com/data.json\"","effect":"allow","broken":"not allowed in a policy: the call has no field 'uurl'"},"wins":true,"overrides":[],"overriddenBy":[]}]}
 * @gallery unknown {"rows":null}
 * @gallery still reading {}
 */
export function AccessTab({ rows, focus, onAll }: { rows?: PolicyRow[] | null; focus?: string; onAll: () => void }) {
    const found = focus ? rows?.filter((r) => r.entry.id === focus) : undefined;
    return (
        <div class="sum-access">
            {focus ? <button type="button" class="test-btn sum-access-all" onClick={onAll}>Show all policies</button> : null}
            {rows === undefined ? <p class="sum-empty">Reading the policies…</p>
                : rows === null ? <p class="sum-empty">Not known. This session's policies could not be read.</p>
                : !found ? <AccessList rows={rows} />
                : found.length ? found.map((r) => <AccessRow key={`one:${rowKey(r)}`} row={r} open />)
                : <p class="sum-empty">This policy no longer exists.</p>}
        </div>
    );
}
