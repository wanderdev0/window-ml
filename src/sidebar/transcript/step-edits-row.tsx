// step-edits-row.tsx — the person's "edited N files" row under a python_exec step's Out (FILE_ATTACHMENTS.md, "A cell's
// edits as diffs"): collapsed to one line, it opens to each file the cell changed with its diff, or its sizes and why
// there is none. Its words are step-edits-words.ts's, which the Markdown export says too.

import { useState } from "preact/hooks";
import type { StepEdits } from "../../session/step-edits";
import { stepEditNote, stepEditsLabel } from "../../session/step-edits-words";
import { Disclosure } from "../disclosure";
import { DiffLines } from "../code-diff";
import { languageOrText } from "../format";
import { cursorTipPlain } from "../ui-kit";

/** The highlighter's language for a file, from its name's extension, or plain text (no guessing over the rows). */
const langOf = (path: string): string => { const m = /\.([A-Za-z0-9]+)$/.exec(path); return languageOrText(m?.[1]?.toLowerCase()); };

/**
 * The person's row of what a python_exec cell changed under `/files/agent/`: one line, opened to each file's diff or its
 * sizes and why. Draws nothing for a step with no `edits` (one stored before slice 3, or a cell that changed nothing).
 * Paths and row text are outside text: drawn as text, the name's tip through `cursorTipPlain`.
 * @group transcript
 * @gallery closed {"edits":{"files":[{"path":"agent/a.py","change":"edited","before":9,"after":9,"rows":[{"kind":"same","text":"import os","a":1,"b":1},{"kind":"del","text":"x = 1","a":2},{"kind":"add","text":"x = 2","b":2}]},{"path":"agent/data.bin","change":"edited","before":512,"after":640,"stat":"binary"}]}}
 * @gallery open {"defaultOpen":true,"edits":{"files":[{"path":"agent/a.py","change":"edited","before":9,"after":9,"rows":[{"kind":"same","text":"import os","a":1,"b":1},{"kind":"del","text":"x = 1","a":2},{"kind":"add","text":"x = 2","b":2}]},{"path":"agent/notes.md","change":"new","after":24,"rows":[{"kind":"add","text":"# notes","b":1},{"kind":"add","text":"first try","b":2}]},{"path":"agent/data.bin","change":"edited","before":512,"after":640,"stat":"binary"},{"path":"agent/log.txt","change":"edited","before":2048,"after":4096,"stat":"shared"},{"path":"agent/big.csv","change":"edited","before":204800,"after":409600,"stat":"long"}],"more":3}}
 * @param edits the step's stored field
 * @param defaultOpen start opened (the gallery shows the files)
 */
export function StepEditsRow({ edits, defaultOpen = false }: { edits?: StepEdits; defaultOpen?: boolean }) {
    const [open, setOpen] = useState(defaultOpen);   // state: ui — whether the row is opened
    if (!edits?.files?.length) return null;
    return (
        <div class="stedits">
            <Disclosure label={<span class="stedits-head">{stepEditsLabel(edits)}</span>} open={open} onToggle={setOpen}>
                {/* Drawn only once opened: a step can hold up to 2000 rows, and a closed row costs none of them. */}
                {open ? <div class="stedits-list">
                    {edits.files.map((f, i) => (
                        <div class="stedits-file" key={i}>
                            <div class="stedits-name"><span class="stedits-path" tabIndex={0} {...cursorTipPlain(`/files/${f.path}`)}>{f.path}</span>
                                <span class="stedits-note">{stepEditNote(f)}</span></div>
                            {f.rows?.length ? <DiffLines rows={f.rows} lang={langOf(f.path)} class="stedits-diff" /> : null}
                        </div>
                    ))}
                    {edits.more ? <div class="stedits-more dim">and {edits.more} more</div> : null}
                </div> : null}
            </Disclosure>
        </div>
    );
}
