// marked-process.test.mjs — how a host row reads its own job's processes out of `ps` output (tests/e2e/marked-process.mjs).
import test from "node:test";
import assert from "node:assert/strict";
import { parseMarked, shellsOf } from "./e2e/marked-process.mjs";

// --- reading a `ps -o pid=,command=` listing ---

const MARKER = "wml-job-0123456789abcdef";
// The shape procps prints on Linux: a right-aligned pid, then the whole argv.
const LINUX_PS = [
    "      1 /sbin/init",
    `   4101 /usr/bin/bwrap --ro-bind / / --unshare-pid -- bash job.sh ${MARKER}`,
    `   4102 bash job.sh ${MARKER}`,
    "   4103 sleep 0.2",
    "   4104 ps -axww -o pid=,command=",
    "   4105 bash job.sh wml-job-ffffffffffffffff",
    "",
].join("\n");

test("the wrapper and the shell both carry the marker; other jobs, the sleep and ps do not", () => {
    assert.deepEqual(parseMarked(LINUX_PS, MARKER).map((p) => p.pid), [4101, 4102]);
});

test("only the shell counts as the command running, never a wrapper around it", () => {
    assert.deepEqual(shellsOf(parseMarked(LINUX_PS, MARKER), "job.sh", MARKER).map((p) => p.pid), [4102]);
    assert.deepEqual(shellsOf(parseMarked(LINUX_PS, MARKER, [4102]), "job.sh", MARKER), []);
    assert.equal(shellsOf([{ pid: 7, command: `/bin/bash job.sh ${MARKER}` }], "job.sh", MARKER).length, 1);
});

test("an empty marker is refused, so it never names every process", () => {
    assert.throws(() => parseMarked(LINUX_PS, ""), /empty marker/);
});
