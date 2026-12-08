import type { FlowView } from "@eutropia/core";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useTexts } from "./texts";
import { theme } from "./theme";

type Chats = Extract<FlowView, { kind: "chats" }>;

/** A name's initials, for a group or member with no picture. */
export function initialsOf(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => [...word][0]?.toUpperCase() ?? "")
    .join("");
}

/** A picture, or the name's initials in a circle. */
export function Avatar(props: { name: string; url: string | null; size: number; accent: string }) {
  const round = { width: props.size, height: props.size, borderRadius: props.size / 2 };
  if (props.url) {
    return <Image source={{ uri: props.url }} style={round} accessibilityIgnoresInvertColors />;
  }
  return (
    <View style={[styles.initials, round, { backgroundColor: props.accent }]}>
      <Text style={styles.initialsText}>{initialsOf(props.name)}</Text>
    </View>
  );
}

/**
 * The chat list, before a scripted round starts: the round's group, with its preview line.
 * Opening it starts the round. The plain look: step 7b draws the Messenger template's.
 */
export function ChatsScreen(props: { view: Chats; accent: string; onOpen: () => void }) {
  const texts = useTexts();
  const { group } = props.view;
  return (
    <View style={styles.column} testID="stage-chats">
      <Text style={styles.title} accessibilityRole="header">
        {texts.chatsTitle}
      </Text>
      <Pressable
        testID="chat-row"
        accessibilityRole="button"
        accessibilityLabel={group.name}
        onPress={props.onOpen}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <Avatar name={group.name} url={group.avatarUrl} size={48} accent={props.accent} />
        <View style={styles.words}>
          <Text style={styles.name} numberOfLines={1}>
            {group.name}
          </Text>
          <Text style={styles.preview} numberOfLines={1}>
            {group.preview}
          </Text>
        </View>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  column: { flex: 1, width: "100%", maxWidth: 640, alignSelf: "center" },
  title: { fontSize: 22, fontWeight: "700", color: theme.ink, padding: 16 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 10,
    backgroundColor: theme.surface,
  },
  pressed: { opacity: 0.7 },
  words: { flex: 1 },
  name: { fontSize: 16, fontWeight: "600", color: theme.ink },
  preview: { fontSize: 14, color: theme.muted, marginTop: 2 },
  initials: { alignItems: "center", justifyContent: "center" },
  initialsText: { color: theme.surface, fontWeight: "700" },
});
