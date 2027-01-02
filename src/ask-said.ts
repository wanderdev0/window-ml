// ask-said.ts — what an ask asked for, in the words of the line it leaves once it is answered (the panel's step, both exports).

import type { StepAsk } from "./contract/contract-debug";
import { PAGE_ASK_KIND } from "./page-ask";
import { putSubject } from "./shell/sh-put";
import { filesEditSubject } from "./session/files-edit-ask";
import { serverCardLines } from "./tools/server-ask";

/**
 * What an ask asked for: the verb for "Asked to …" and the subject. Read from the ask's own facts, the ones its card
 * drew, so the line never names more than the card did. A kind this build does not know, or facts without the field,
 * give the verb alone with an empty subject.
 * @param a the ask, as the step or the export carries it
 * @returns `verb` in our words, and `what` as the facts hold it: text from outside, to be drawn as text
 */
export function askSaid(a: Pick<StepAsk, "kind" | "facts">): { verb: string; what: string } {
    const f = a.facts;
    const text = (v: unknown): string => (typeof v === "string" ? v : "");
    switch (a.kind) {
        case "put": return { verb: "write", what: putSubject(f) };
        case "fetch": return { verb: "fetch", what: text(f?.url) };
        case "sheet": return { verb: "read the Google Sheet", what: text(f?.sheet) };
        case "files-edit": return { verb: "delete", what: filesEditSubject(f) };
        case "server": return { verb: "make the server call", what: serverCardLines(f)?.[0]?.value ?? "" };
        case PAGE_ASK_KIND: {
            const tool = text(f?.tool), origin = text(f?.origin);
            return { verb: "run the page's tool", what: tool && origin ? `${tool} from ${origin}` : tool };
        }
        default: return { verb: "run", what: Array.isArray(f?.argv) ? (f.argv as unknown[]).map(String).join(" ") : "" };
    }
}
