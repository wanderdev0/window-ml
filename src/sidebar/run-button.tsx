// run-button.tsx — the ▶ Run button the Python bench and the Run state console share, which is a Stop while a script can be stopped.

import type { ComponentChildren } from "preact";
import { IconPlay, IconStop } from "./icons";

/**
 * The bench's ▶ Run button (`.bench-play`): a green outline triangle that is a neutral square, labelled Stop, while something runs
 * AND it can be stopped (`onStop`). With no `onStop` a running button is only disabled, and keeps its Run label and its
 * triangle, in the neutral running colour: the Run state console cannot stop a read it has sent.
 * @param running something is running
 * @param disabled the idle button cannot run (nothing to run); a running one is disabled unless it can stop
 * @param onRun the click while idle
 * @param onStop the click while running; leave it out where there is no Stop
 * @param children the tooltip (`<span class="tt-pop">`), if any
 */
export function RunButton({ running, disabled, onRun, onStop, children }: { running: boolean; disabled: boolean; onRun: () => void; onStop?: () => void; children?: ComponentChildren }) {
    const stop = running && !!onStop;
    return (
        <button class={`tt bench-play${running ? " is-stop" : ""}`} disabled={stop ? false : running || disabled} onClick={stop ? onStop : onRun} aria-label={stop ? "Stop" : "Run"}>
            {stop ? <IconStop /> : <IconPlay />}
            {children}
        </button>
    );
}
