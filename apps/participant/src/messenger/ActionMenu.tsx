import { fill, REACTIONS, type Reaction } from "@eutropia/core";
import type { ReactNode } from "react";
import { Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { useTexts } from "../texts";
import { theme } from "../theme";
import { ForwardIcon, ReplyIcon } from "./Icons";

/**
 * What holding a message opens, or its button on hover on a computer (ADR 39), as mockup
 * screen 2 draws it: the message lifted out over the dimmed chat, the six reactions in a pill
 * above it, and Reply and Forward below. There's no Copy or Delete. Tapping outside closes it.
 */
export function ActionMenu(props: {
  /** The message, drawn as the chat draws it. */
  children: ReactNode;
  /** Whether it's the person's own, which sits on the right. */
  mineSide: boolean;
  /** The person's own reaction to the message, which is marked, and taken back if tapped. */
  mine: string | null;
  reactions: boolean;
  replies: boolean;
  forward: boolean;
  onReact(emoji: Reaction | null): void;
  onReply(): void;
  onForward(): void;
  onClose(): void;
}) {
  const texts = useTexts();
  return (
    <Modal transparent visible onRequestClose={props.onClose} animationType="fade">
      <Pressable style={styles.away} onPress={props.onClose} accessible={false}>
        <View
          style={[styles.column, props.mineSide ? styles.right : styles.left]}
          testID="action-menu"
          accessibilityRole="menu"
          accessibilityLabel={texts.messageActions}
        >
          {props.reactions && (
            <View style={styles.pill}>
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
          <View pointerEvents="none" style={styles.message}>
            {props.children}
          </View>
          {(props.replies || props.forward) && (
            <View style={styles.menu}>
              {props.replies && (
                <Pressable
                  testID="menu-reply"
                  accessibilityRole="menuitem"
                  onPress={props.onReply}
                  style={({ pressed }) => [styles.item, pressed && styles.pressed]}
                >
                  <Text style={styles.itemText}>{texts.reply}</Text>
                  <ReplyIcon colour={theme.muted} />
                </Pressable>
              )}
              {props.forward && (
                <Pressable
                  testID="menu-forward"
                  accessibilityRole="menuitem"
                  onPress={props.onForward}
                  style={({ pressed }) => [styles.item, pressed && styles.pressed]}
                >
                  <Text style={styles.itemText}>{texts.forward}</Text>
                  <ForwardIcon colour={theme.muted} size={18} />
                </Pressable>
              )}
            </View>
          )}
        </View>
      </Pressable>
    </Modal>
  );
}

const styles = StyleSheet.create({
  away: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.4)",
    justifyContent: "center",
    padding: 12,
  },
  column: { width: "100%", maxWidth: 496, alignSelf: "center", gap: 8 },
  left: { alignItems: "flex-start" },
  right: { alignItems: "flex-end" },
  pill: {
    flexDirection: "row",
    gap: 2,
    padding: 4,
    borderRadius: 26,
    backgroundColor: theme.head,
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
  message: { maxWidth: "86%" },
  menu: { minWidth: 180, backgroundColor: theme.head, borderRadius: 12, overflow: "hidden" },
  item: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 24,
    paddingHorizontal: 16,
  },
  pressed: { backgroundColor: theme.ground },
  itemText: { fontSize: 16, color: theme.ink },
});
