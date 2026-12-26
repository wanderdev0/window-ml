// switch.tsx — the on/off switch (a toggle drawn over a native checkbox) for a setting that is turned on or off, and the input a Settings row uses to draw either one.

import { createContext } from "preact";
import { useContext } from "preact/hooks";

/** What a switch or a row's checkbox takes: the input's own state and handler. */
export interface SwitchProps {
    checked: boolean;
    disabled?: boolean;
    onChange?: (e: any) => void;
    "aria-label"?: string;
}

/**
 * A switch: a toggle for an on/off setting, a native checkbox with `role="switch"`, so the keyboard, a click on its
 * label, `checked` and `disabled` work as a checkbox's do. The look is all CSS on `input.switch` (sidebar.css).
 * @group primitives, controls
 * @gallery on {"checked": true, "aria-label": "Example setting"}
 * @gallery off {"checked": false, "aria-label": "Example setting"}
 * @gallery disabled on {"checked": true, "disabled": true, "aria-label": "Example setting"}
 * @gallery disabled off {"checked": false, "disabled": true, "aria-label": "Example setting"}
 */
export function Switch(props: SwitchProps) {
    return <input type="checkbox" role="switch" class="switch" {...props} />;
}

/** Whether the Settings rows below draw a `Switch` or the plain checkbox. The chat page provides true; the DevTools
 *  panel provides nothing and keeps its checkboxes. */
export const SwitchRows = createContext(false);

/**
 * The input of a Settings row that turns one setting on or off: a `Switch` under `SwitchRows`, else a plain checkbox.
 * @group primitives, controls
 * @gallery none a plain checkbox outside the chat page's settings; see `Switch` for the other look
 */
export function OnOff(props: SwitchProps) {
    return useContext(SwitchRows) ? <Switch {...props} /> : <input type="checkbox" {...props} />;
}
