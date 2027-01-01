// visible-outside-readers.test.mjs — every place in the panel that reads a name, note, completion, token or error written outside the extension, listed by file and count, so a new reader is looked at before it draws one unmarked.
//
// LIMIT: it follows the DECLARED FIELDS in `FIELDS` through the compiler, and nothing else. A new type that carries outside
// text, a field read through `any` or a cast, and a copy already held in a local variable are not seen: add the new
// type's field to the list. A count says where to look; whether the place marks is asserted by the rows that read its DOM
// (tests/visible-*.test.mjs, tests/run-state-view.test.mjs, tests/run-state-console-editor.test.mjs).
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Project, ts } from "../scripts/refactor/project.mjs";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The declarations that carry outside text to a drawing place: file, the type's name, the fields, and for a union the member's `type`. */
const FIELDS = [
    ["src/contract/contract-debug.ts", "DebugAgentConfig", ["name", "description", "summary"], "tools"],
    ["src/contract/contract-debug.ts", "DebugAgentConfig", ["system", "systemAppend"]],
    ["src/contract/contract-server.ts", "ServerTool", ["id", "name", "description"]],
    ["src/contract/contract-server.ts", "ServerToolFunction", ["name", "description"]],
    ["src/sidebar/transcript/json-tree.tsx", "JsonSchemaNode", ["description"]],
    ["src/watch-complete.ts", "WatchCompletion", ["label", "detail"]],
    ["src/sidebar/code/code-editor-api.ts", "EditorSuggestion", ["label", "detail"]],
    ["src/state-watch.ts", "WatchResult", ["error", "expr"]],
    ["src/contract/contract-render.ts", "RenderDescriptor", ["token", "error"], "exec-out"],
    ["src/contract/contract-render.ts", "RenderDescriptor", ["token", "error"], "python-out"],
    ["src/sw/sw-policy-view.ts", "PolicyEntry", ["label", "source", "broken"]],
];

/** Where the panel, the chat page and the popup draw. Code that only carries a value (the worker, the tools) is not listed. */
const DRAWS = /^src\/(?:sidebar|chat|gallery)\/|^src\/[\w-]+\.tsx$|^src\/popup\.ts$/;

/** How often each file reads each field. A changed count means: look at the new reader, mark what it draws, then list it. */
const READ_BY = {
    "DebugAgentConfig(tools).name": { "src/sidebar/transcript/agent-detail.tsx": 3, "src/sidebar/export/export.ts": 2, "src/sidebar/step-limit.ts": 1 },   // step-limit: compared with the step's tool, never drawn
    "DebugAgentConfig(tools).description": { "src/sidebar/transcript/agent-detail.tsx": 4, "src/sidebar/export/export.ts": 2 },
    "DebugAgentConfig(tools).summary": { "src/sidebar/transcript/agent-detail.tsx": 1, "src/sidebar/export/export.ts": 2 },
    "DebugAgentConfig.system": { "src/sidebar/transcript/agent-detail.tsx": 1, "src/sidebar/export/export.ts": 2 },
    "DebugAgentConfig.systemAppend": { "src/sidebar/transcript/agent-detail.tsx": 2, "src/sidebar/export/export.ts": 2 },
    "ServerTool.id": { "src/sidebar/settings/settings.tsx": 7 },
    "ServerTool.name": { "src/sidebar/settings/settings.tsx": 2 },
    "ServerTool.description": { "src/sidebar/settings/settings.tsx": 1 },
    "ServerToolFunction.name": { "src/sidebar/settings/settings.tsx": 3 },
    "ServerToolFunction.description": { "src/sidebar/settings/settings.tsx": 3 },
    "JsonSchemaNode.description": { "src/sidebar/transcript/json-tree.tsx": 2 },
    "WatchCompletion.label": { "src/sidebar/run-state-view.tsx": 2 },
    "WatchCompletion.detail": { "src/sidebar/run-state-view.tsx": 2 },
    "EditorSuggestion.label": { "src/sidebar/code/code-editor-api.ts": 1, "src/sidebar/cm-editor.ts": 1 },
    "EditorSuggestion.detail": { "src/sidebar/code/code-editor-api.ts": 1, "src/sidebar/cm-editor.ts": 1 },
    "WatchResult.error": { "src/sidebar/run-state-view.tsx": 2 },
    "WatchResult.expr": { "src/sidebar/run-state-view.tsx": 1 },
    "RenderDescriptor(exec-out).token": { "src/sidebar/transcript/render-panel.tsx": 3 },
    "RenderDescriptor(exec-out).error": { "src/sidebar/transcript/render-panel.tsx": 3, "src/sidebar/format.ts": 1, "src/sidebar/export/export.ts": 3 },   // format: whether there is one, never drawn
    "RenderDescriptor(python-out).token": { "src/sidebar/transcript/render-panel.tsx": 5 },
    "RenderDescriptor(python-out).error": { "src/sidebar/transcript/render-panel.tsx": 4, "src/sidebar/transcript/agent-detail.tsx": 2, "src/sidebar/format.ts": 1 },   // format: whether there is one, never drawn
    "PolicyEntry.label": { "src/chat/session-access.tsx": 1 },
    "PolicyEntry.source": { "src/chat/session-access.tsx": 1 },
    "PolicyEntry.broken": { "src/chat/session-access.tsx": 2 },
};

/** Fewer readers than this in all means the search broke, whatever the list above says. */
const FLOOR = 40;

let service;
before(() => {
    const project = new Project(ROOT);
    for (const f of project.names) if (!f.startsWith(path.join(ROOT, "src") + path.sep)) project.names.delete(f);
    service = project.ls;
    const faults = service.getProgram().getOptionsDiagnostics().map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "));
    assert.deepEqual(faults, [], "the compiler has its library: without it a read resolves to `any` and is not counted");
});

/** The declaration of each listed field; one that is gone fails here, by name. */
function declared([file, type, fields, part]) {
    const source = service.getProgram().getSourceFile(path.join(ROOT, file));
    const decl = source.statements.find((s) => (ts.isInterfaceDeclaration(s) || ts.isTypeAliasDeclaration(s)) && s.name.text === type);
    assert.ok(decl, `${file}: ${type} is declared`);
    const groups = [];
    const visit = (n) => {
        if (ts.isInterfaceDeclaration(n) || ts.isTypeLiteralNode(n)) groups.push(n);
        ts.forEachChild(n, visit);
    };
    visit(decl);
    const named = (g, f) => g.members.find((m) => m.name?.getText(source) === f);
    const group = !part ? groups[0]
        : groups.find((g) => named(g, "type")?.type?.getText(source) === `"${part}"`)
            ?? groups.find((g) => g.parent.parent?.name?.getText(source) === part || g.parent.name?.getText(source) === part);
    assert.ok(group, `${file}: ${type} has ${part}`);
    return fields.map((f) => {
        const m = named(group, f);
        assert.ok(m, `${file}: ${type}${part ? ` (${part})` : ""} has ${f}`);
        return { key: `${type}${part ? `(${part})` : ""}.${f}`, file: path.join(ROOT, file), at: m.name.getStart(source) };
    });
}

/** Reads of one field in the drawing code, by file: a write, a declaration and an object's own key are not reads. */
function readers({ file, at }) {
    const n = {};
    const seen = new Set();
    for (const r of service.findReferences(file, at).flatMap((x) => x.references)) {
        const f = path.relative(ROOT, r.fileName).split(path.sep).join("/");
        const id = `${f}:${r.textSpan.start}`;
        if (!DRAWS.test(f) || r.isWriteAccess || seen.has(id)) continue;
        seen.add(id);
        n[f] = (n[f] ?? 0) + 1;
    }
    return n;
}

// --- who reads it ---

test("the drawing code reads each listed field only in the files and as often as listed", () => {
    const got = Object.fromEntries(FIELDS.flatMap(declared).map((d) => [d.key, readers(d)]));
    // The floor comes first: a compiler that resolves nothing finds no reader, and must not pass as "nothing new".
    const counts = Object.entries(got).map(([k, by]) => [k, Object.values(by).reduce((a, b) => a + b, 0)]);
    assert.deepEqual(counts.filter(([, n]) => n < 1).map(([k]) => k), [], "every listed field has at least one reader");
    assert.ok(counts.reduce((a, [, n]) => a + n, 0) >= FLOOR, `at least ${FLOOR} readers in all`);
    assert.deepEqual(got, READ_BY);
});
