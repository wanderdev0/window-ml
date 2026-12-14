// host-columns.tsx — a model's host memory as TWO breakdowns of one total, for the drilled-in tip and the load tip.

import { hostColumnRows } from "../../resource/resource-bands";
import { formatBytes, type HostMemory, type MemoryBreakdown } from "../../resource/resource-model";
import { partFill } from "./chart-paint";

/**
 * WHAT A MODEL HOLDS ON THE HOST, as two columns over one total (docs/spec/RESOURCE_PANEL.md §4.8, §3.5).
 *
 * `split` (`memory_host`) says what the bytes are FOR; `memory` (`host_memory`) regroups the SAME bytes by what the
 * kernel can do with them. Both sum to one figure to the byte, so they are drawn side by side under it, never as
 * one stack of seven. An old server sends `split` alone: one column and no second, never a column of zeros. The
 * rows and their words are `hostColumnRows` (pure, tested); this only lays them out.
 * @group resource-panel
 * @gallery {"model": "gemma4:e2b", "split": {"weights": 5798814007, "kvCache": 836763648, "compute": 1054783569, "recurrentState": 0, "output": 1048576, "projector": 0, "other": 0}, "memory": {"mapped": 5798814007, "pinned": 905204203, "allocated": 987391590, "resident": {"mapped": 1464455168, "anon": 2208518144, "shmem": 992862208, "swap": 0}}}
 */
export function HostColumns({ model, split, memory, sep = false }: { model: string; split?: MemoryBreakdown; memory?: HostMemory;
        /** Open with a rule: the load tip's sections each do, the drilled-in tip's do not. */
        sep?: boolean }) {
    const c = hostColumnRows(split, memory);
    if (!c) return null;
    return (
        <>
            <div class={`rc-tip-line rc-tip-sec${sep ? " sep" : ""}`}>on the host <span class="rc-tip-pbytes">{formatBytes(c.total)}</span></div>
            <div class={`rc-host-cols${c.heldRows && c.forRows.length ? "" : " one"}`}>
                {c.forRows.length ? (
                    <div class="rc-host-col">
                        {c.forRows.map((p) => (
                            <div class="rc-tip-line rc-tip-part" key={p.key}>
                                <i class="rc-tip-dot" style={{ background: partFill(model, p.key) }} />
                                <span class="rc-tip-plabel">{p.label}</span>
                                <span class="rc-tip-pbytes">{formatBytes(p.bytes)}</span>
                            </div>
                        ))}
                    </div>
                ) : null}
                {c.heldRows ? (
                    <div class="rc-host-col">
                        {c.heldRows.map((h) => (
                            <div class="rc-tip-line rc-tip-part" key={h.key}>
                                <span class="rc-tip-plabel">{h.label}</span>
                                <span class="rc-tip-pbytes">{formatBytes(h.bytes)}</span>
                            </div>
                        ))}
                        {c.inRam ? <div class="rc-tip-line rc-tip-dim">{c.inRam}</div> : null}
                    </div>
                ) : null}
            </div>
            {c.runner ? <div class="rc-tip-line rc-tip-dim">{c.runner}</div> : null}
            {c.swap ? <div class="rc-tip-line rc-tip-warn">{c.swap}</div> : null}
        </>
    );
}
