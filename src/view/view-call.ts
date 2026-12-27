// view-call.ts — how a call of `ml.view.compile` is read: the forms models write, reduced to one template, one handle and one name.

// Both routes an exec takes read the call with this one function, so they cannot differ: an approved exec's isolated world
// (sw-isolated-exec.ts, which embeds its SOURCE, so it may use nothing outside itself) and the worker's read-only survey
// (readonly-exec/policy.ts `mlFacade`). docs/spec/PROVENANCE_TEMPLATES.md, "`ml.view.compile`"; docs/dev/readonly-exec.md.

/** A call as read: `args` for the worker's compile (the template; the handle, null when the call names none; the name,
 *  `false` for one that is no text), or `refused`, which of the two refusals made before the worker is asked. */
export type ViewCall = { args: [template: string, handle: string | null, name?: string | false] } | { refused: "viewTemplate" | "viewOneHandle" };

/** The two refusals a python_exec cell reads in its own words, by the key an exec's have (`ISO_REFUSED`, sw/iso-channel.ts):
 *  a call that names no handle, and one whose template is no text. Any other refusal reads the same in both languages. */
export const VIEW_CELL_REFUSED = {
    viewHandle: "ml.view.compile: name the output by its handle, the string \"@tool:<id>\", never the data itself. Return the data as JSON from one cell, then compile in a later cell with that cell's @tool:<id>.",
    viewTemplate: "ml.view.compile: the template is one string, for example \"({ data }) => <Text>{data.name}</Text>\", and the handle comes second, \"@tool:<id>\".",
} as const;

/**
 * Read one call. `(template, handle, { name })`, or one object holding compile_view's own arguments `{ template, tokens,
 * name }` (`token` and `data` name the handle too); the handle is its string, a result object's own `token` field, or a list
 * of exactly one handle. Every field is an own DATA property: a getter never runs, and no other field is read. A name crosses
 * whole: a cut here would hide a registered value from the worker's scrub of the name as written.
 * @param template the first argument
 * @param data the second
 * @param opts the third
 * @returns the call's strings, or which refusal it gets
 */
export function viewCallArgs(template: unknown, data?: unknown, opts?: unknown): ViewCall {
    // In a list and not bound to a name of its own: a bundler that keeps function names wraps a named one in a helper, which
    // the isolated world this source is embedded in does not have.
    const read = [(o: unknown, k: string): unknown => {
        const p = o !== null && typeof o === "object" ? Object.getOwnPropertyDescriptor(o, k) : undefined;
        return p && ("value" in p ? p.value : false);
    }];
    if (template !== null && typeof template === "object") {
        const o = template;
        const h = ["tokens", "token", "data"].map((k) => read[0](o, k)).find((v) => v !== undefined);
        template = read[0](o, "template");
        if (h !== undefined) data = h;
        if (read[0](o, "name") !== undefined) opts = o;
    }
    // A list of exactly one handle string is that handle; any other list of strings is refused by name, and a list holding
    // anything else is data, which names no handle.
    let many = false;
    if (Array.isArray(data)) {
        const len = read[0](data, "length"), first = read[0](data, "0");
        many = len === 0 || (Number(len) > 1 && typeof first === "string");
        data = len === 1 && typeof first === "string" ? first : null;
    }
    if (typeof template !== "string") return { refused: "viewTemplate" };
    if (many) return { refused: "viewOneHandle" };
    const token = typeof data === "string" ? data : read[0](data, "token");
    const handle = typeof token === "string" ? token : null;
    const n = read[0](opts, "name");
    if (n === undefined || n === null) return { args: [template, handle] };
    return { args: [template, handle, typeof n === "string" ? n : typeof n === "number" ? String(n) : false] };
}
