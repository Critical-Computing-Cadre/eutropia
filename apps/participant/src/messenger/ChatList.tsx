import type { FlowView } from "@eutropia/core";
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { initialsOf } from "../ChatsScreen";
import { useTexts } from "../texts";
import { avatarGround, GROUP_GROUND, theme } from "../theme";
import { SearchIcon } from "./Icons";
import { clockOf } from "./look";
import { Menu } from "./Menu";

type Chats = Extract<FlowView, { kind: "chats" }>;

/** A picture, or the name's initials on a colour. */
export function Face(props: { name: string; url: string | null; size: number; ground: string }) {
  const round = { width: props.size, height: props.size, borderRadius: props.size / 2 };
  if (props.url) {
    return <Image source={{ uri: props.url }} style={round} accessibilityIgnoresInvertColors />;
  }
  return (
    <View style={[styles.initials, round, { backgroundColor: props.ground }]}>
      <Text style={[styles.initialsText, { fontSize: props.size * 0.36 }]}>
        {initialsOf(props.name)}
      </Text>
    </View>
  );
}

/**
 * The Messenger template's chat list (mockup screen 5): the round's group on top, new, with its
 * first line and an unread count, and under it the study's made-up chats. Opening the group
 * starts the round. Tapping another chat is recorded and opens nothing.
 */
export function ChatList(props: {
  view: Chats;
  accent: string;
  reportLabel: string;
  onOpen(): void;
  onTap(chat: string): void;
  onReport(): void;
  onLeave(): void;
}) {
  const texts = useTexts();
  const { group, others } = props.view;
  const now = clockOf(new Date().toISOString());
  return (
    <View style={styles.screen} testID="stage-chats">
      <View style={styles.top}>
        <Text style={styles.title} accessibilityRole="header">
          {texts.chatsTitle}
        </Text>
        <Menu reportLabel={props.reportLabel} onReport={props.onReport} onLeave={props.onLeave} />
      </View>
      <ScrollView>
        <View style={styles.search} accessible={false}>
          <SearchIcon colour={theme.muted} />
          <Text style={styles.searchText}>{texts.search}</Text>
        </View>
        <Pressable
          testID="chat-row"
          accessibilityRole="button"
          accessibilityLabel={group.name}
          onPress={props.onOpen}
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
        >
          <Face name={group.name} url={group.avatarUrl} size={48} ground={GROUP_GROUND} />
          <View style={styles.words}>
            <Text style={styles.name} numberOfLines={1}>
              {group.name}
            </Text>
            <Text style={styles.line} numberOfLines={1}>
              {group.preview}
            </Text>
          </View>
          <View style={styles.when}>
            <Text style={[styles.time, { color: props.accent, fontWeight: "600" }]}>{now}</Text>
            <Text style={[styles.badge, { backgroundColor: props.accent }]} testID="chat-unread">
              {group.unread}
            </Text>
          </View>
        </Pressable>
        {others.map((chat, at) => (
          <Pressable
            key={chat.key}
            testID={`chat-other-${chat.key}`}
            accessibilityRole="button"
            accessibilityLabel={chat.name}
            onPress={() => props.onTap(chat.key)}
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          >
            <Face name={chat.name} url={chat.avatarUrl} size={48} ground={avatarGround(at + 3)} />
            <View style={styles.words}>
              <Text style={styles.name} numberOfLines={1}>
                {chat.name}
              </Text>
              <Text style={styles.line} numberOfLines={1}>
                {chat.last}
              </Text>
            </View>
            {chat.time !== null && (
              <View style={styles.when}>
                <Text style={styles.time}>{chat.time}</Text>
              </View>
            )}
          </Pressable>
        ))}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    backgroundColor: theme.head,
  },
  top: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingLeft: 16,
    paddingRight: 4,
    paddingTop: 6,
  },
  title: { fontSize: 22, fontWeight: "700", color: theme.ink },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 14,
    marginVertical: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 20,
    backgroundColor: theme.ground,
  },
  searchText: { color: theme.muted, fontSize: 15 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    minHeight: 68,
    paddingHorizontal: 16,
    paddingVertical: 8,
  },
  pressed: { backgroundColor: theme.ground },
  words: { flex: 1, minWidth: 0 },
  name: { fontSize: 16, fontWeight: "600", color: theme.ink },
  line: { fontSize: 14, color: theme.muted, marginTop: 2 },
  when: { alignItems: "flex-end", gap: 4 },
  time: { fontSize: 12, color: theme.muted },
  badge: {
    minWidth: 20,
    textAlign: "center",
    color: "#FFFFFF",
    fontSize: 12,
    fontWeight: "600",
    borderRadius: 10,
    overflow: "hidden",
    paddingHorizontal: 6,
    paddingVertical: 1,
  },
  initials: { alignItems: "center", justifyContent: "center" },
  initialsText: { color: "#FFFFFF", fontWeight: "700" },
});
