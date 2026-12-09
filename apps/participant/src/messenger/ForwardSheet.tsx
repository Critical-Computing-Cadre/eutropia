import { useState } from "react";
import { Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useTexts } from "../texts";
import { avatarGround, ON_PICTURE, theme } from "../theme";
import { Face } from "./ChatList";
import { CloseIcon, SearchIcon, SendIcon } from "./Icons";

/** At most this many chats can be picked at once, as in the apps people know. */
export const MOST_FORWARDS = 5;

type ForwardChat = { key: string; name: string; avatarUrl: string | null; last: string };

/**
 * "Forward to…" (mockup screen 2): a sheet over the chat with a search box and the study's
 * made-up chats. Up to five are picked, and the bar at the foot names them beside Send. Nothing
 * is sent anywhere: the server keeps which were picked (ADR 39). Closing it sends nothing.
 */
export function ForwardSheet(props: {
  chats: ForwardChat[];
  accent: string;
  onSend(chats: string[]): void;
  onClose(): void;
}) {
  const texts = useTexts();
  const [search, setSearch] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const wanted = search.trim().toLocaleLowerCase();
  const shown = props.chats.filter((chat) => chat.name.toLocaleLowerCase().includes(wanted));
  const toggle = (key: string) =>
    setPicked((now) =>
      now.includes(key)
        ? now.filter((other) => other !== key)
        : now.length < MOST_FORWARDS
          ? [...now, key]
          : now,
    );
  // In the order the study lists them, as the server keeps them.
  const inOrder = props.chats.filter((chat) => picked.includes(chat.key));
  return (
    <Modal transparent visible onRequestClose={props.onClose} animationType="slide">
      <View style={styles.shade}>
        <Pressable style={styles.away} onPress={props.onClose} accessible={false} />
        <View style={styles.sheet} testID="forward-sheet" accessibilityViewIsModal>
          <View style={styles.grab} />
          <View style={styles.top}>
            <Text style={styles.title} accessibilityRole="header">
              {texts.forwardTo}
            </Text>
            <Pressable
              testID="forward-close"
              accessibilityRole="button"
              accessibilityLabel={texts.closeForward}
              onPress={props.onClose}
              style={styles.close}
            >
              <CloseIcon colour={theme.muted} />
            </Pressable>
          </View>
          <View style={styles.search}>
            <SearchIcon colour={theme.muted} />
            <TextInput
              testID="forward-search"
              value={search}
              onChangeText={setSearch}
              placeholder={texts.search}
              placeholderTextColor={theme.muted}
              accessibilityLabel={texts.search}
              style={styles.searchInput}
            />
          </View>
          <Text style={styles.heading}>{texts.recentChats}</Text>
          <ScrollView style={styles.list}>
            {shown.map((chat) => {
              const on = picked.includes(chat.key);
              return (
                <Pressable
                  key={chat.key}
                  testID={`forward-chat-${chat.key}`}
                  accessibilityRole="checkbox"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={chat.name}
                  onPress={() => toggle(chat.key)}
                  style={styles.row}
                >
                  <Face
                    name={chat.name}
                    url={chat.avatarUrl}
                    size={40}
                    ground={avatarGround(props.chats.indexOf(chat))}
                  />
                  <View style={styles.words}>
                    <Text style={styles.name} numberOfLines={1}>
                      {chat.name}
                    </Text>
                    {chat.last !== "" && (
                      <Text style={styles.last} numberOfLines={1}>
                        {chat.last}
                      </Text>
                    )}
                  </View>
                  <View
                    style={[styles.check, on && { borderColor: props.accent }]}
                    testID={on ? "forward-picked" : undefined}
                  >
                    {on && <View style={[styles.dot, { backgroundColor: props.accent }]} />}
                  </View>
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={styles.bar}>
            <Text style={styles.names} numberOfLines={1}>
              {inOrder.map((chat) => chat.name).join(", ")}
            </Text>
            <Pressable
              testID="forward-send"
              accessibilityRole="button"
              accessibilityLabel={texts.forwardSend}
              accessibilityState={{ disabled: inOrder.length === 0 }}
              disabled={inOrder.length === 0}
              onPress={() => props.onSend(inOrder.map((chat) => chat.key))}
              style={[
                styles.send,
                { backgroundColor: props.accent },
                inOrder.length === 0 && styles.off,
              ]}
            >
              <SendIcon colour={ON_PICTURE} />
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  shade: { flex: 1, backgroundColor: "rgba(0,0,0,0.4)" },
  away: { flex: 1, minHeight: 80 },
  sheet: {
    width: "100%",
    maxWidth: 520,
    maxHeight: "85%",
    alignSelf: "center",
    backgroundColor: theme.head,
    borderTopLeftRadius: 16,
    borderTopRightRadius: 16,
    paddingBottom: 8,
  },
  grab: {
    alignSelf: "center",
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: theme.line,
    marginTop: 8,
  },
  top: { flexDirection: "row", alignItems: "center", paddingLeft: 16, paddingRight: 4 },
  title: { flex: 1, fontSize: 16, fontWeight: "600", color: theme.ink },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  search: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginHorizontal: 14,
    marginBottom: 6,
    paddingHorizontal: 14,
    borderRadius: 18,
    backgroundColor: theme.ground,
  },
  searchInput: { flex: 1, minHeight: 36, fontSize: 14, color: theme.ink },
  heading: { marginHorizontal: 16, marginVertical: 6, fontSize: 13, color: theme.muted },
  list: { flexGrow: 0 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingVertical: 8,
    minHeight: 56,
  },
  words: { flex: 1, minWidth: 0 },
  name: { fontSize: 15, fontWeight: "600", color: theme.ink },
  last: { fontSize: 13, color: theme.muted },
  check: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 2,
    borderColor: theme.muted,
    alignItems: "center",
    justifyContent: "center",
  },
  dot: { width: 12, height: 12, borderRadius: 6 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    paddingTop: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: theme.line,
  },
  names: { flex: 1, fontSize: 14, color: theme.ink },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  off: { opacity: 0.4 },
});
