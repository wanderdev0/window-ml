// stub-css.mjs — lets a plain Node test import a source module that pulls in a bundled stylesheet
// (sidebar/export.ts → an hljs theme), by making every `.css` import an empty string.
//
// Under tsx a `.css` specifier can reach either of Node's two loaders, so both are covered:
//   • `require()`: there is no handler for `.css`, so Node falls back to the `.js` one, which parses the stylesheet
//     as JavaScript and throws a SyntaxError. A `.css` extension that returns an empty string is registered instead.
//   • `import`: the `resolve` hook answers with the URL of css-null.cjs. It has to be a real file: tsx tries to open
//     a `data:` URL as one.
// The hook is registered with `registerHooks()`, on this thread. With `register()`, Node 26.15.1 aborts while loading
// some modules that import each other.
//
// Import this before the module under test.
import Module, { registerHooks } from "node:module";

const EMPTY = new URL("./css-null.cjs", import.meta.url).href;

Module._extensions[".css"] = (module) => { module.exports = ""; };   // require() path
registerHooks({                                                      // import path
    resolve(specifier, context, next) {
        if (specifier.endsWith(".css") && context.conditions.includes("import")) return { url: EMPTY, shortCircuit: true };
        return next(specifier, context);
    },
});
