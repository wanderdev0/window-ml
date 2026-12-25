// random-label.ts — random names for the calls a proposed policy is judged on, with no fixed marker a policy could name.

/** Random integers below `n`, `count` of them. */
export function randoms(count: number, n: number): number[] {
    const r = new Uint32Array(count);
    crypto.getRandomValues(r);
    return [...r].map((x) => x % n);
}

/** A DNS label of random letters and digits, of random length (3 to 12): no prefix, no fixed shape to exclude. */
export function randomLabel(): string {
    const [len, ...cs] = randoms(13, 36);
    return cs.slice(0, 3 + (len % 10)).map((c) => c.toString(36)).join("");
}
