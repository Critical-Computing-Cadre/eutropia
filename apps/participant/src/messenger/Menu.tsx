import { useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTexts } from "../texts";
import { theme } from "../theme";
import { MoreIcon } from "./Icons";

/**
 * The ⋮ in a Messenger header: Report a problem and Leave the study, which the Plain look keeps
 * in its top bar. Tapping outside closes it.
 */
export function Menu(props: { reportLabel: string; onReport(): void; onLeave(): void }) {
  const texts = useTexts();
  const [open, setOpen] = useState(false);
  const act = (what: () => void) => () => {
    setOpen(false);
    what();
  };
  return (
    <View>
      <Pressable
        testID="chat-menu"
        accessibilityRole="button"
        accessibilityLabel={texts.moreMenu}
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((was) => !was)}
        style={styles.button}
      >
        <MoreIcon colour={theme.muted} />
      </Pressable>
      {open && (
        <>
          <Pressable style={styles.away} onPress={() => setOpen(false)} accessible={false} />
          <View style={styles.menu} testID="more-menu">
            <Pressable
              testID="report-button"
              accessibilityRole="button"
              style={styles.item}
              onPress={act(props.onReport)}
            >
              <Text style={styles.text}>{props.reportLabel}</Text>
            </Pressable>
            <Pressable
              testID="leave-button"
              accessibilityRole="button"
              style={styles.item}
              onPress={act(props.onLeave)}
            >
              <Text style={[styles.text, styles.danger]}>{texts.leaveStudy}</Text>
            </Pressable>
          </View>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  button: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  away: { position: "fixed" as "absolute", top: 0, left: 0, right: 0, bottom: 0, zIndex: 9 },
  menu: {
    position: "absolute",
    top: 44,
    right: 0,
    zIndex: 10,
    minWidth: 200,
    backgroundColor: theme.head,
    borderRadius: 12,
    overflow: "hidden",
    shadowColor: "#000",
    shadowOpacity: 0.25,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 2 },
  },
  item: { minHeight: 48, justifyContent: "center", paddingHorizontal: 16 },
  text: { fontSize: 15, color: theme.ink },
  danger: { color: theme.dangerInk },
});
