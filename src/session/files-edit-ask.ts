// files-edit-ask.ts — what the card of a model's delete under attached/ says: the file, its size and when it was attached, from the facts the policies judged (docs/spec/FILE_MANAGE.md, "The `files-edit` consumer").

import { markedParts } from "../agent/security";
import { formatBytes } from "../resource/resource-model";
import { localInstant } from "../readonly-exec/policy-time";
import type { ShCardLine } from "../shell/sh-call";

/** The most characters of a file's name on a card. */
const CARD_FILE_NAME_MAX = 60;

/** An attached file's name on a card: one line, its middle cut when long (its ending stays), each control character marked. */
export function cardFileName(name: string): string {
    const cs = [...name], keep = CARD_FILE_NAME_MAX - 1, tail = 20;
    const cut = cs.length > CARD_FILE_NAME_MAX ? `${cs.slice(0, keep - tail).join("")}…${cs.slice(-tail).join("")}` : name;
    return markedParts(cut, "prose", true).map((p) => p.text).join("");
}

/** The file's name in an ask's facts, or undefined for facts of another shape. */
function nameIn(facts: Record<string, unknown> | undefined): string | undefined {
    const m = typeof facts?.path === "string" ? /^attached\/[^/]+\/([^/]+)$/.exec(facts.path) : null;
    return m ? cardFileName(m[1]!) : undefined;
}

/**
 * A delete ask's one-line subject, for an answered ask's line and the export: the file's name. Empty for facts of another shape.
 * @param facts the ask's facts
 */
export const filesEditSubject = (facts: Record<string, unknown> | undefined): string => nameIn(facts) ?? "";

/**
 * The card's lines for a model's delete of one attached file. Undefined for facts of another shape, which are drawn as they are.
 * @param facts the ask's facts
 */
export function filesEditCardLines(facts: Record<string, unknown> | undefined): ShCardLine[] | undefined {
    const name = nameIn(facts);
    if (name === undefined) return undefined;
    const { size, attachedAt, referenced } = facts as { size?: unknown; attachedAt?: unknown; referenced?: unknown };
    return [
        { label: "file", value: name },
        ...(typeof size === "number" ? [{ label: "size", value: formatBytes(size) }] : []),
        ...(typeof attachedAt === "string" && Number.isFinite(Date.parse(attachedAt)) ? [{ label: "attached", value: localInstant(attachedAt) }] : []),
        ...(referenced === true ? [{ label: "in use", value: "the conversation the model reads still names this file", warn: true }] : []),
    ];
}
