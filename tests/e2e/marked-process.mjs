// marked-process.mjs — finding a test's own shell job from OUTSIDE its sandbox, by a unique marker in its argv.
//
// A pid read inside a sandbox may be numbered in a namespace of its own (`$$` under bubblewrap), so it says nothing about
// a process out here. A job is given a marker as an extra argument, and every process whose command line holds it is read
// from `ps`: the shell, and any wrapper that carries the command it runs.

import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";

/** A marker no other process on this machine has. */
export const newMarker = () => `wml-job-${randomBytes(8).toString("hex")}`;

/**
 * The processes in `ps -o pid=,command=` output whose command line holds `marker`, less the pids in `exclude`.
 * @param {string} text the output
 * @param {string} marker
 * @param {number[]} [exclude]
 * @returns {{ pid: number, command: string }[]}
 */
export function parseMarked(text, marker, exclude = []) {
    if (!marker) throw new Error("an empty marker would name every process");
    return text.split("\n").flatMap((line) => {
        const m = /^\s*(\d+)\s+(.*)$/.exec(line);
        if (!m || !m[2].includes(marker) || exclude.includes(Number(m[1]))) return [];
        return [{ pid: Number(m[1]), command: m[2] }];
    });
}

/** The ones among `processes` that are the shell running `script` with `marker`, not a wrapper around that command. */
export const shellsOf = (processes, script, marker) => processes.filter(({ command }) => {
    const [program, ...args] = command.trim().split(" ");
    return /(^|\/)bash$/.test(program) && args.join(" ") === `${script} ${marker}`;
});

/** Every process on the machine carrying `marker`, but for this one and the `ps` that lists them. Throws when `ps` does. */
export function markedProcesses(marker) {
    const text = execFileSync("ps", ["-axww", "-o", "pid=,command="], { encoding: "utf8", maxBuffer: 1 << 26 });
    return parseMarked(text, marker, [process.pid]).filter(({ command }) => !/^(\S*\/)?ps -axww /.test(command));
}

/** SIGKILL to what carries `marker`, listed right before the signals. */
export function killMarked(marker) {
    for (const { pid } of markedProcesses(marker)) {
        try { process.kill(pid, "SIGKILL"); } catch (e) { if (e.code !== "ESRCH") throw e; }
    }
}
