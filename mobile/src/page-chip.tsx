// page-chip.tsx — the page a session's next turn works on, as a chip above the phone's composer: the native half of the
// chat page's `PagePick` (src/chat/page-chip.tsx), drawn from `SessionChrome.pagePick` with the page's words.

import { Pressable, StyleSheet, Text } from "react-native";
import { pageChipView, type PagePickState } from "../../src/chat/page-pick";
import { SIZE, usePalette } from "./theme";

/** The chip: `page: none ▾` (or the tab's title) opening the resume sheet through `onPick`; between turns only, so a
 *  run that is going says the pick waits; a device that may not resume the session gets the words and no button. */
export function PageChipNative({ pick, onPick }: { pick: PagePickState; onPick: () => void }) {
    const p = usePalette();
    const v = pageChipView(pick);
    if (!v.button) {
        return <Text style={[s.chip, s.text, { color: p.fgDim, borderColor: p.border }]} numberOfLines={1} accessibilityRole="text"
            {...(v.label !== null ? { accessibilityLabel: v.label } : {})}>{v.text}</Text>;
    }
    return (
        <Pressable accessibilityRole="button" accessibilityLabel={v.label ?? undefined}
            onPress={onPick} style={({ pressed }) => [s.chip, { borderColor: p.border, backgroundColor: p.panel }, pressed && { opacity: 0.8 }]}>
            <Text style={[s.text, { color: p.fg }]} numberOfLines={1}>{v.text}</Text>
        </Pressable>
    );
}

/** The page chip's look on the phone. */
const s = StyleSheet.create({
    // A pill a thumb can hit (44 pt), at the slot's start.
    chip: { minHeight: 44, justifyContent: "center", borderWidth: StyleSheet.hairlineWidth, borderRadius: 999, paddingHorizontal: 14, overflow: "hidden" },
    // Its words, one line, cut at the end.
    text: { fontSize: SIZE.small, textAlignVertical: "center", lineHeight: 42 },
});
