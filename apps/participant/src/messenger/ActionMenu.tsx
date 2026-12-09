import { fill, REACTIONS, type Reaction } from "@eutropia/core";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useTexts } from "../texts";
import { theme } from "../theme";

/**
 * What holding a message opens, or its button on hover on a computer (ADR 39): the six
 * reactions in a row, then Reply. There's no Copy or Delete. Tapping outside closes it.
 */
export function ActionMenu(props: {
  /** The person's own reaction to the message, which is marked, and taken back if tapped. */
  mine: string | null;
  reactions: boolean;
  replies: boolean;
  onReact(emoji: Reaction | null): void;
  onReply(): void;
  onClose(): void;
}) {
  const texts = useTexts();
  return (
    <Modal transparent visible onRequestClose={props.onClose} animationType="fade">
      <Pressable style={styles.away} onPress={props.onClose} accessible={false}>
        <View
          style={styles.menu}
          testID="action-menu"
          accessibilityRole="menu"
          accessibilityLabel={texts.messageActions}
        >
          {props.reactions && (
            <View style={styles.row}>
              {REACTIONS.map((emoji) => {
                const chosen = emoji === props.mine;
                return (
                  <Pressable
                    key={emoji}
                    testID={`react-${emoji}`}
                    accessibilityRole="button"
                    accessibilityLabel={fill(chosen ? texts.takeBackReaction : texts.reactWith, {
                      emoji,
                    })}
                    accessibilityState={{ selected: chosen }}
                    onPress={() => props.onReact(chosen ? null : emoji)}
                    style={[styles.emoji, chosen && styles.chosen]}
                  >
                    <Text style={styles.emojiText}>{emoji}</Text>
                  </Pressable>
                );
              })}
            </View>
          )}
          {props.replies && (
            <Pressable
              testID="menu-reply"
              accessibilityRole="menuitem"
              onPress={props.onReply}
              style={({ pressed }) => [styles.item, pressed && styles.pressed]}
            >
              <Text style={styles.itemText}>{texts.reply}</Text>
            </Pressable>
          )}
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  away: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.35)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  menu: {
    width: "100%",
    maxWidth: 340,
    backgroundColor: theme.head,
    borderRadius: 16,
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderBottomWidth: 1,
    borderBottomColor: theme.line,
  },
  emoji: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  chosen: { backgroundColor: theme.ground },
  emojiText: { fontSize: 26 },
  item: { minHeight: 48, justifyContent: "center", paddingHorizontal: 18 },
  pressed: { backgroundColor: theme.ground },
  itemText: { fontSize: 16, color: theme.ink },
});
