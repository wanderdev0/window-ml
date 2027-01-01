// offscreen-unanswered.mjs — asserting that the offscreen document does not answer a sender, in a test that fakes its workers.

import assert from "node:assert/strict";

/**
 * Send `msg` from `sender` and assert that no listener answers it, no worker starts and nothing is posted to one.
 * It waits on setImmediate only, so a test that mocks setTimeout can use it.
 * @param {{ send: (msg: object, sender: object) => Promise<unknown>, workers: { posts: unknown[] }[], msg: object, sender: object, what: string }} o
 *   `send` resolves with undefined when no listener takes the message; `workers` is the test's list of fake workers
 * @returns {Promise<void>}
 */
export async function assertUnanswered({ send, workers, msg, sender, what }) {
    const posted = () => workers.map((w) => w.posts.length);
    const before = posted();
    const WAITING = "a listener took the message";
    let answer = WAITING;
    void send(msg, sender).then((r) => { answer = r; });
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    assert.equal(answer, undefined, `${what}: not answered`);
    assert.deepEqual(posted(), before, `${what}: no worker started and nothing was posted to one`);
}
