// step-edits-row.tsx — the person's "edited N files" row under a python_exec step's Out (FILE_ATTACHMENTS.md, "A cell's
// edits as diffs"): collapsed to one line, it opens to each file the cell changed with its diff, or its sizes and why
// there is none, as a list or as cards (one file at a time, CardDeck). Its words are step-edits-words.ts's, which the
// Markdown export says too.

import { useEffect, useMemo, useState } from "preact/hooks";
import type { StepEdits } from "../../session/step-edits";
import { stepEditNote, stepEditsLabel } from "../../session/step-edits-words";
import { Disclosure } from "../disclosure";
import { DiffLines } from "../code-diff";
import { languageOrText } from "../format";
import { useRawView } from "../raw-view";
import { CardDeck, cursorTipPlain } from "../ui-kit";
import { WarnCard } from "../settings/settings-row";
import { extOf, renderFile } from "./file-renderers";
import { services } from "../services";
import { RawToggle } from "./user-text";
import { askFileOpen, fileGoToHere, hasGoToModifier, isMacPlatform, modHeld, requestFileGoTo, watchModifier } from "./file-goto";

/** The highlighter's language for a file, from its name's extension, or plain text (no guessing over the rows). */
const langOf = (path: string): string => languageOrText(extOf(path) || undefined);

/** What the two halves of a rendered file's switch say. */
const EDIT_RAW_TIPS = { rendered: "The changed records, drawn by the file's type.", raw: "The changed lines, as stored." };

/** The most steps whose edits row keeps how it was left; past it, the step set longest ago forgets first. */
export const STEP_EDITS_VIEWS_MAX = 200;

/** How a step's edits row was left: as a list or as cards, and the card shown. */
interface EditsView { cards: boolean; index: number }
const views = new Map<string, EditsView>();   // state: ui — per step (stepKey): list or cards and the card shown, at most STEP_EDITS_VIEWS_MAX, oldest out; a windowed-out step reads it back

/** Keep a step's view as the newest, dropping the oldest past the cap. */
function remember(key: string, v: EditsView): void {
    views.delete(key);
    views.set(key, v);
    if (views.size > STEP_EDITS_VIEWS_MAX) views.delete(views.keys().next().value as string);
}

/** One file of the row: its path, its sizes and why, and its diff when it has rows. */
function EditFile({ f, hash }: { f: StepEdits["files"][number]; hash?: string }) {
    // The file type's view of the stored rows, or null (the line rows, with no switch). The calm view hides the switch
    // and puts a block back on rendered when it is entered (useRawView).
    const view = useMemo(() => (f.rows?.length ? renderFile(extOf(f.path), { form: "rows", rows: f.rows, head: f.head }) : null), [f]);
    const [raw, setRaw] = useRawView();   // rendered by default when the file's type draws a view
    // The "go to" gesture, for a step of a known session: the chat page's own files panel answers it, and the DevTools panel
    // and the overlay sidebar, which have none, open the chat page at the file.
    const here = fileGoToHere.value, away = here ? null : services().openChatAtFile;
    const goto = !!hash && (here || !!away);
    useEffect(() => { if (goto) watchModifier(); }, [goto]);
    // Kept with its path: cards mode reuses this component from file to file.
    const [notOpened, setNotOpened] = useState<{ path: string; why: string } | null>(null);   // state: ui — why the last open of a file did not happen, until the click is tried again
    const go = (e: Event) => {
        e.preventDefault(); e.stopPropagation();
        setNotOpened(null);
        askFileOpen(away ?? requestFileGoTo, hash!, f.path, (why) => setNotOpened({ path: f.path, why }));
    };
    const key = isMacPlatform() ? "\u2318-click" : "Ctrl-click";
    const tip = <>/files/{f.path}<span class="tt-note">{goto ? `${key} or Enter: open in the ${here ? "" : "chat page's "}files panel` : "Open this session in the chat page to see the file in its files panel."}</span></>;
    const lines = f.rows?.length ? <DiffLines rows={f.rows} lang={langOf(f.path)} class="stedits-diff" /> : null;
    return (
        <div class="stedits-file">
            <div class="stedits-name"><span class={`stedits-path${goto && modHeld.value ? " stedits-link" : ""}`} tabIndex={0} {...cursorTipPlain(tip)}
                onClick={goto ? (e) => { if (hasGoToModifier(e)) go(e); } : undefined}
                onKeyDown={goto ? (e) => { if (e.key === "Enter") go(e); } : undefined}>{f.path}</span>
                <span class="stedits-note">{stepEditNote(f)}</span>
                {view ? <RawToggle raw={raw} onRaw={setRaw} tips={EDIT_RAW_TIPS} /> : null}
                {/* Always mounted: a live region that appears already filled may not be read out. */}
                <div class="stedits-refused" role="status">{notOpened?.path === f.path ? <WarnCard tone="amber" title="Warning">{notOpened.why}</WarnCard> : null}</div></div>
            {view ? (raw ? lines : <div class="stedits-view">{view}</div>) : lines}
        </div>
    );
}

/**
 * The person's row of what a python_exec cell changed under `/files/agent/`: one line, opened to each file's diff or its
 * sizes and why, as a list or as cards (with two files or more). Draws nothing for a step with no `edits` (one stored before slice 3, or a cell that changed nothing).
 * Paths and row text are outside text: drawn as text, the name's tip through `cursorTipPlain`.
 * @group transcript
 * @gallery closed {"edits":{"files":[{"path":"agent/a.py","change":"edited","before":9,"after":9,"rows":[{"kind":"same","text":"import os","a":1,"b":1},{"kind":"del","text":"x = 1","a":2},{"kind":"add","text":"x = 2","b":2}]},{"path":"agent/data.bin","change":"edited","before":512,"after":640,"stat":"binary"}]}}
 * @gallery cards {"defaultOpen":true,"defaultCards":true,"edits":{"files":[{"path":"agent/a.py","change":"edited","before":9,"after":9,"rows":[{"kind":"same","text":"import os","a":1,"b":1},{"kind":"del","text":"x = 1","a":2},{"kind":"add","text":"x = 2","b":2}]},{"path":"agent/notes.md","change":"new","after":24,"rows":[{"kind":"add","text":"# notes","b":1},{"kind":"add","text":"first try","b":2}]},{"path":"agent/data.bin","change":"edited","before":512,"after":640,"stat":"binary"}],"more":3}}
 * @gallery open {"defaultOpen":true,"edits":{"files":[{"path":"agent/a.py","change":"edited","before":9,"after":9,"rows":[{"kind":"same","text":"import os","a":1,"b":1},{"kind":"del","text":"x = 1","a":2},{"kind":"add","text":"x = 2","b":2}]},{"path":"agent/notes.md","change":"new","after":24,"rows":[{"kind":"add","text":"# notes","b":1},{"kind":"add","text":"first try","b":2}]},{"path":"agent/data.bin","change":"edited","before":512,"after":640,"stat":"binary"},{"path":"agent/log.txt","change":"edited","before":2048,"after":4096,"stat":"shared"},{"path":"agent/big.csv","change":"edited","before":204800,"after":409600,"stat":"long"}],"more":3}}
 * @gallery csv {"defaultOpen":true,"edits":{"files":[{"path":"agent/sales.csv","change":"edited","before":412,"after":418,"head":"region,month,units,note","rows":[{"kind":"gap","skipped":18},{"kind":"same","text":"north,2026-10,1200,ok","a":19,"b":19},{"kind":"del","text":"south,2026-10,950,late","a":20},{"kind":"del","text":"east,2026-10,700,ok","a":21},{"kind":"add","text":"south,2026-10,990,late","b":20},{"kind":"add","text":"east,2026-10,700,checked","b":21},{"kind":"same","text":"central,2026-10,810,ok","a":22,"b":22},{"kind":"add","text":"west,2026-10,640,new","b":23},{"kind":"same","text":"","a":23,"b":24}]}]}}
 * @param edits the step's stored field
 * @param defaultOpen start opened (the gallery shows the files)
 * @param defaultCards start as cards, when the step has no view kept (the gallery)
 * @param viewKey the step's key (stepKey), under which its list or cards and its card are kept; none keeps nothing
 * @param hash the step's session hash; with it, a file name opens in the chat page's files panel (Cmd or Ctrl-click, Enter)
 */
export function StepEditsRow({ edits, defaultOpen = false, defaultCards = false, viewKey, hash }: {
    edits?: StepEdits; defaultOpen?: boolean; defaultCards?: boolean; viewKey?: string; hash?: string;
}) {
    const [open, setOpen] = useState(defaultOpen);   // state: ui — whether the row is opened
    const [view, setView] = useState<EditsView>(() => (viewKey ? views.get(viewKey) : undefined) ?? { cards: defaultCards, index: 0 });   // state: ui — this mount's copy of the step's kept view
    if (!edits?.files?.length) return null;
    const files = edits.files;
    const set = (v: EditsView): void => { setView(v); if (viewKey) remember(viewKey, v); };
    const cards = view.cards && files.length > 1;
    const index = Math.min(view.index, files.length - 1);
    return (
        <div class="stedits">
            <Disclosure label={<span class="stedits-head">{stepEditsLabel(edits)}</span>} open={open} onToggle={setOpen}>
                {/* Drawn only once opened: a step can hold up to 2000 rows, and a closed row costs none of them. */}
                {open ? <div class="stedits-list">
                    {files.length > 1 ? <div class="stedits-mode" role="group" aria-label="Show files as">
                        <button class={`stedits-mode-seg${cards ? "" : " on"}`} aria-pressed={!cards} onClick={() => set({ ...view, cards: false })}>List</button>
                        <button class={`stedits-mode-seg${cards ? " on" : ""}`} aria-pressed={cards} onClick={() => set({ ...view, cards: true })}>Cards</button>
                    </div> : null}
                    {cards
                        ? <CardDeck cls="stedits-deck" index={index} count={files.length} onMove={(to) => set({ cards: true, index: to })}
                            label="Files this cell changed" prevLabel="Previous file" nextLabel="Next file">
                            <EditFile f={files[index]!} hash={hash} />
                        </CardDeck>
                        : files.map((f, i) => <EditFile key={i} f={f} hash={hash} />)}
                    {edits.more ? <div class="stedits-more dim">and {edits.more} more</div> : null}
                </div> : null}
            </Disclosure>
        </div>
    );
}
