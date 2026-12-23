// notice-line.tsx — a line the worker said to a run's model (`agent-notice-say`), as the transcript draws it.

import { Disclosure } from "../disclosure";

/** The heading each known source of a worker's line is drawn under; a source this build does not know has none. */
export const NOTICE_HEADINGS: Readonly<Record<string, string>> = { files: "Files not saved" };

/** A LINE THE WORKER SAID TO THE MODEL (a file the run was writing was discarded unsaved): one quiet line in the run's
 *  flow, in the style of the worker's notes and never a bubble on the person's side, that opens to the exact text the
 *  model got. A source this build does not know is drawn as that plain text, with no heading.
 *  @group sidebar/transcript
 *  @gallery files {"source": "files", "text": "[files: '/files/agent/out.csv' was not saved: it was opened for writing and never closed. Nothing of that write was kept.]"}
 *  @gallery unknown-source {"source": "later", "text": "[later: a line from a source this build does not know]"} */
export function NoticeSayLine({ source, text }: { source: string; text: string }) {
    const heading = Object.hasOwn(NOTICE_HEADINGS, source) ? NOTICE_HEADINGS[source] : undefined;
    if (!heading) return <div class="arun-note notice-line">{text}</div>;
    return (
        <div class="arun-note notice-line" data-notice={source}>
            <Disclosure label={heading} defaultOpen>
                <pre class="task-line-raw">{text}</pre>
            </Disclosure>
        </div>
    );
}
