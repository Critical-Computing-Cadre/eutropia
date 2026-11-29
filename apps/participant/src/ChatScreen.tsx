import { MAX_MESSAGE_LENGTH } from "@eutropia/core";
import { useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useKeyboardHeight } from "./useKeyboardHeight";
import { type Partner, useSocket } from "./useSocket";

function statusOf(partners: Partner[]): string {
  if (partners.some((partner) => partner.typing)) return "Typing…";
  return partners.some((partner) => partner.online) ? "Online" : "Offline";
}

/** The plain chat: a title, the partner's status, the messages, and a box to write in. */
export function ChatScreen(props: { session: string; role: string; title: string }) {
  const chat = useSocket(props.session, props.role);
  const keyboard = useKeyboardHeight();
  const [draft, setDraft] = useState("");
  const list = useRef<FlatList>(null);

  function change(text: string) {
    setDraft(text);
    chat.noteTyping(text.length > 0);
  }

  function submit() {
    const text = draft.trim();
    if (!text) return;
    chat.send(text);
    setDraft("");
  }

  return (
    <View style={[styles.screen, { paddingBottom: keyboard }]}>
      <View style={styles.header}>
        <Text style={styles.title}>{props.title}</Text>
        <Text style={styles.status} testID="partner-status">
          {statusOf(chat.partners)}
        </Text>
        <Text style={styles.connection} testID="connection">
          {chat.connected ? "" : "Reconnecting…"}
        </Text>
      </View>
      <FlatList
        testID="message-list"
        ref={list}
        // Oldest first, as it reads, and kept at the newest message. A list drawn upside down
        // would be simpler, but in a browser it scrolls backwards and reads newest first to a
        // screen reader.
        data={chat.timeline.bubbles}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
        keyExtractor={(bubble) => bubble.key}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => (
          <View
            testID={item.mine ? "bubble-mine" : "bubble-theirs"}
            style={[
              styles.bubble,
              item.mine ? styles.mine : styles.theirs,
              item.state !== "shown" && styles.sending,
            ]}
          >
            <Text style={styles.text}>{item.text}</Text>
            {item.state === "failed" && (
              <Text style={styles.failed} testID="not-sent">
                Not sent
              </Text>
            )}
          </View>
        )}
      />
      <View style={styles.composer}>
        <TextInput
          testID="message-input"
          style={styles.input}
          value={draft}
          onChangeText={change}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder="Write a message"
          accessibilityLabel="Message"
          onSubmitEditing={submit}
          submitBehavior="submit"
          returnKeyType="send"
        />
        <Pressable
          testID="send-button"
          style={styles.send}
          onPress={submit}
          accessibilityRole="button"
        >
          <Text style={styles.sendText}>Send</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: "#ffffff",
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
  header: {
    paddingVertical: 10,
    paddingHorizontal: 14,
    borderBottomWidth: 1,
    borderBottomColor: "#dde",
  },
  title: { fontSize: 17, fontWeight: "600", color: "#1f2a30" },
  status: { fontSize: 13, color: "#556", marginTop: 2 },
  connection: { fontSize: 12, color: "#a15c00", minHeight: 16 },
  list: { padding: 12, gap: 8 },
  bubble: { maxWidth: "80%", paddingVertical: 8, paddingHorizontal: 12, borderRadius: 14 },
  mine: { alignSelf: "flex-end", backgroundColor: "#c6e2ff" },
  theirs: { alignSelf: "flex-start", backgroundColor: "#eeeeee" },
  sending: { opacity: 0.6 },
  failed: { fontSize: 12, color: "#a11", marginTop: 2 },
  text: { fontSize: 16, color: "#1f2a30" },
  composer: {
    flexDirection: "row",
    gap: 8,
    padding: 10,
    borderTopWidth: 1,
    borderTopColor: "#dde",
  },
  input: {
    flex: 1,
    borderWidth: 1.5,
    borderColor: "#222",
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 8,
    fontSize: 16,
  },
  send: {
    backgroundColor: "#2e7d32",
    borderRadius: 20,
    paddingHorizontal: 18,
    justifyContent: "center",
  },
  sendText: { color: "#ffffff", fontSize: 16, fontWeight: "600" },
});
