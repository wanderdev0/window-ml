// step-images.ts — the one check for the pictures a tool step carries: its inline images, its render slots and its feedback.

// A step's picture is drawn, exported and sent to the model only when `rasterRefusal` (raster.ts) has nothing against it.
// The loop applies the check to a tool's answer (agent-loop.ts), and the reducer to every step it reads
// (debug-reducer.ts), so a step stored before the check, or one from another device, is held to it too.

import type { LocateSubstep, RenderDescriptor, ToolFeedback } from "./contract/contract-render";
import { drawnFormats, rasterRefusal } from "./raster";

/** Why a step's picture is left out (`rasterRefusal`). */
export type ImageRefusal = "type" | "size";

/** The parts of a step, or of a tool's answer, that can hold a picture. */
export interface StepImages {
    renderIn?: RenderDescriptor;
    renderOut?: RenderDescriptor;
    feedback?: ToolFeedback;
    /** inline vision: one picture for the model */
    image?: string;
    imageLabel?: string;
    /** inline vision: several */
    images?: { image: string; label?: string }[];
}

type Say = (why: ImageRefusal) => void;

/** `o` without those of `keys` that hold something other than a picture; `o` itself when all are fine or absent. */
function without<T extends object>(o: T, keys: readonly string[], say: Say): T {
    let out: Record<string, unknown> | null = null;
    for (const k of keys) {
        const v = (o as Record<string, unknown>)[k];
        if (v === undefined || v === null || v === "") continue;   // no picture is not a refused one
        const why = rasterRefusal(v);
        if (why) { say(why); out ??= { ...o } as Record<string, unknown>; delete out[k]; }
    }
    return (out ?? o) as T;
}

const isObject = (v: unknown): v is object => typeof v === "object" && v !== null && !Array.isArray(v);

/** A render descriptor with only pictures that pass: a refused `image` is no descriptor at all, any other kind loses the
 *  field and keeps the rest. A descriptor, or a `locate`'s stages, in a shape no view reads is not kept. */
function descriptor(d: RenderDescriptor | undefined, say: Say): RenderDescriptor | undefined {
    if (!d) return d;
    if (!isObject(d)) return undefined;
    if (d.type === "image") {
        const why = rasterRefusal(d.src);
        if (!why) return d;
        say(why);
        return undefined;
    }
    if (d.type === "look" || d.type === "python-in" || d.type === "python-out") return without(d, ["image"], say);
    if (d.type === "locate" && d.substeps) {
        const had: unknown[] = Array.isArray(d.substeps) ? d.substeps : [];
        const substeps = had.filter(isObject).map((s) => without(s as LocateSubstep, ["image", "rawImage"], say));
        return had === d.substeps && substeps.length === had.length && substeps.every((s, i) => s === had[i]) ? d : { ...d, substeps };
    }
    return d;
}

/**
 * A step, or a tool's answer, with every picture the check refuses left out, and every picture slot it cannot read.
 * @param s the step or the answer
 * @returns `s` itself when nothing was left out, else a copy; and why the first refused picture was
 */
export function withStepImages<T extends StepImages>(s: T): { kept: T; refused?: ImageRefusal } {
    let refused: ImageRefusal | undefined;
    const say: Say = (why) => { refused ??= why; };
    const renderIn = descriptor(s.renderIn, say), renderOut = descriptor(s.renderOut, say);
    const feedback = !s.feedback ? s.feedback : isObject(s.feedback) ? without(s.feedback, ["image"], say) : undefined;
    let top = without(s, ["image"], say);
    if (top !== s) { top = { ...top }; delete top.imageLabel; }
    let images = s.images;
    if (Array.isArray(images)) {
        const ok = images.filter((im) => { const why = rasterRefusal(im?.image); if (why) say(why); return !why; });
        if (ok.length !== images.length) images = ok.length ? ok : undefined;
    } else if (images) { say("type"); images = undefined; }
    const same = !refused && renderIn === s.renderIn && renderOut === s.renderOut && feedback === s.feedback;
    return same ? { kept: s } : { kept: { ...top, renderIn, renderOut, feedback, images }, ...(refused ? { refused } : {}) };
}

const because = (why: ImageRefusal): string => why === "size" ? "it is too large" : `it is not a ${drawnFormats()}`;

/**
 * The sentence the views and the exports write on a step a picture was left out of.
 * @param why the refusal
 * @returns the sentence
 */
export const stepImageNote = (why: ImageRefusal): string => `This step came with an image that is not shown: ${because(why)}.`;

/**
 * The line the model reads after a tool's result, when a picture that came with it was left out.
 * @param why the refusal
 * @returns the line
 */
export const stepImageLine = (why: ImageRefusal): string => `[${imageLeftOut(why)}]`;

/**
 * The same words without the brackets: what the model reads at the end of a background task's text (sw-tasks.ts).
 * @param why the refusal
 * @returns the sentence
 */
export const imageLeftOut = (why: ImageRefusal): string => `An image came with this result. You were not given it: ${because(why)}.`;
