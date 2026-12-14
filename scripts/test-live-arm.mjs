// test-live-arm.mjs — whether a runner invocation ASKS for the live rows: the `live` genre was named, or `--files`
// named tests/live.test.js. A full run never asks, so a .env on the machine cannot turn `npm test` into network calls.

/** The whole arming decision, taken from what was asked for rather than from what ended up in the file list: a full
 *  run's list contains live.test.js too, and must still answer no. Pure, so every input is a row in
 *  tests/live-rows.test.mjs. */
export function shouldArm({ genres = [], files = null } = {}) {
    if (files) return files.includes("live.test.js");
    return genres.includes("live");
}

/** The ask an invocation carries, read from its raw argv the way test.mjs parses it: after `--files` the file list
 *  is the ask, otherwise the positional arguments are the genre names (a flag or the bare number after `--jobs` is
 *  not a genre). Pure, so tests/live-rows.test.mjs pins the whole mapping, `[]` included. */
export function askedFrom(argv = []) {
    const fileArg = argv.indexOf("--files");
    if (fileArg >= 0)
        return { files: argv.slice(fileArg + 1).filter((a) => !a.startsWith("-")).map((f) => f.replace(/^tests\//, "")) };
    return { genres: argv.filter((a) => !a.startsWith("-") && !/^\d+$/.test(a)) };
}
