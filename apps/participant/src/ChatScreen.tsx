import { MAX_MESSAGE_LENGTH } from "@eutropia/core";
import { useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { Suggestions } from "./Suggestions";
import { theme } from "./theme";
import { inStage } from "./timeline";
import { useKeyboardHeight } from "./useKeyboardHeight";
import type { Chat, Partner } from "./useSocket";

function statusOf(partners: Partner[]): string {
  if (partners.some((partner) => partner.typing)) return "Typing…";
  return partners.some((partner) => partner.online) ? "Online" : "Offline";
}

/** One other person is "Your partner", unless the study gave them a name. More are "Your group". */
function nameOf(partners: Partner[]): string {
  if (partners.length !== 1) return "Your group";
  return partners[0]?.name ?? "Your partner";
}

/**
 * The chat: who's there, the messages, and a box to write in. The box works only while the
 * activity is open. The server refuses anything sent outside it either way. Only the messages
 * sent in this stage are shown: each activity, and each round, has a chat of its own.
 *
 * `side` puts it beside a round's map, at a fixed width, instead of in the middle of the screen.
 */
export function ChatScreen(props: {
  chat: Chat;
  stage: string;
  accent: string;
  open: boolean;
  side?: boolean;
}) {
  const { chat } = props;
  const keyboard = useKeyboardHeight();
  const [draft, setDraft] = useState("");
  // The suggestion pressed into the box, while the box still holds what it put there or a change
  // to it. And the set already answered: once something is sent, that set is spent.
  const [picked, setPicked] = useState<{ id: string; index: number } | null>(null);
  const [spent, setSpent] = useState<string | null>(null);
  const offered = chat.features?.suggestions ? chat.suggested : null;
  const showSuggestions =
    offered !== null && offered.id !== spent && (draft === "" || picked?.id === offered.id);
  const list = useRef<FlatList>(null);
  // With the feature off, the server sends nothing about who's online, so nothing is drawn.
  const showStatus = chat.features?.onlineStatus || chat.features?.typingIndicator;

  function change(text: string) {
    setDraft(text);
    if (text === "") setPicked(null);
    chat.noteTyping(text.length > 0);
  }

  function pick(index: number) {
    const item = offered?.items[index];
    if (!offered || item === undefined) return;
    setPicked({ id: offered.id, index });
    setDraft(item);
    chat.noteTyping(true);
  }

  function submit() {
    const text = draft.trim();
    if (!text || !props.open) return;
    chat.send(text, picked ?? undefined);
    if (offered) setSpent(offered.id);
    setPicked(null);
    setDraft("");
  }

  return (
    <View
      style={[styles.column, props.side && styles.side, { paddingBottom: keyboard }]}
      testID="stage-activity"
    >
      <View style={styles.header}>
        {chat.features?.onlineStatus && (
          <View
            style={[styles.dot, chat.partners.some((p) => p.online) && styles.dotOnline]}
            accessibilityElementsHidden
          />
        )}
        <Text style={styles.name}>{nameOf(chat.partners)}</Text>
        {chat.partners.some((partner) => partner.agent) && (
          <Text style={[styles.ai, { color: props.accent }]} testID="partner-ai">
            AI
          </Text>
        )}
        {showStatus && (
          <Text style={styles.status} testID="partner-status">
            {statusOf(chat.partners)}
          </Text>
        )}
      </View>
      <FlatList
        testID="message-list"
        ref={list}
        // Oldest first, as it reads, and kept at the newest message. A list drawn upside down
        // would be simpler, but in a browser it scrolls backwards and reads newest first to a
        // screen reader.
        data={inStage(chat.timeline, props.stage)}
        onContentSizeChange={() => list.current?.scrollToEnd({ animated: false })}
        keyExtractor={(bubble) => bubble.key}
        contentContainerStyle={styles.list}
        renderItem={({ item }) => (
          <View style={[styles.row, item.mine ? styles.rowMine : styles.rowTheirs]}>
            <View
              testID={item.mine ? "bubble-mine" : "bubble-theirs"}
              style={[
                styles.bubble,
                item.mine ? { backgroundColor: props.accent } : styles.theirs,
                item.state === "sending" && styles.sending,
                item.state === "failed" && styles.failedBubble,
              ]}
            >
              <Text style={[styles.text, item.mine && item.state !== "failed" && styles.textMine]}>
                {item.text}
              </Text>
            </View>
            {item.label !== null && item.state === "shown" && (
              <Text style={styles.under} testID="message-label">
                {item.label}
              </Text>
            )}
            {item.state === "failed" && (
              <Text style={[styles.under, styles.failed]} testID="not-sent">
                Not sent
              </Text>
            )}
          </View>
        )}
      />
      {showSuggestions && offered && (
        <Suggestions
          items={offered.items}
          picked={picked?.id === offered.id ? picked.index : null}
          accent={props.accent}
          onPick={pick}
        />
      )}
      <View style={styles.composer}>
        <TextInput
          testID="message-input"
          style={[styles.input, !props.open && styles.closed]}
          value={draft}
          onChangeText={change}
          editable={props.open}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder={props.open ? "Write a message" : "The chat has ended"}
          placeholderTextColor={theme.muted}
          accessibilityLabel="Message"
          onSubmitEditing={submit}
          submitBehavior="submit"
          returnKeyType="send"
        />
        <Pressable
          testID="send-button"
          style={[styles.send, { backgroundColor: props.accent }, !props.open && styles.closed]}
          onPress={submit}
          disabled={!props.open}
          accessibilityRole="button"
          accessibilityState={{ disabled: !props.open }}
        >
          <Text style={styles.sendText}>Send</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  ai: {
    fontSize: 12,
    fontWeight: "600",
    letterSpacing: 0.5,
    backgroundColor: theme.tint,
    borderRadius: 10,
    overflow: "hidden",
    paddingVertical: 3,
    paddingHorizontal: 8,
  },
  column: {
    flex: 1,
    width: "100%",
    maxWidth: theme.column,
    backgroundColor: theme.surface,
    borderLeftWidth: 1,
    borderRightWidth: 1,
    borderColor: theme.line,
  },
  side: { width: theme.chatSide, maxWidth: theme.chatSide, borderRightWidth: 0 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingVertical: 14,
    paddingHorizontal: 20,
    borderBottomWidth: 1,
    borderBottomColor: theme.line,
  },
  dot: { width: 10, height: 10, borderRadius: 5, backgroundColor: theme.field },
  dotOnline: { backgroundColor: theme.online },
  name: { fontSize: 15, fontWeight: "600", color: theme.ink },
  status: { fontSize: 14, color: theme.muted },
  list: { padding: 20, gap: 10 },
  row: { maxWidth: "76%", gap: 4 },
  rowMine: { alignSelf: "flex-end", alignItems: "flex-end" },
  rowTheirs: { alignSelf: "flex-start", alignItems: "flex-start" },
  bubble: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: 18 },
  theirs: { backgroundColor: theme.theirs },
  sending: { opacity: 0.55 },
  failedBubble: { backgroundColor: "#F6E7E4" },
  text: { fontSize: 16, lineHeight: 22, color: theme.ink },
  textMine: { color: theme.onAccent },
  under: { fontSize: 12, color: theme.muted, paddingHorizontal: 12 },
  failed: { color: theme.dangerInk, fontWeight: "600" },
  composer: {
    flexDirection: "row",
    gap: 10,
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderTopWidth: 1,
    borderTopColor: theme.line,
  },
  input: {
    flex: 1,
    minHeight: 46,
    borderWidth: 1.5,
    borderColor: theme.field,
    borderRadius: 23,
    paddingHorizontal: 16,
    paddingVertical: 8,
    fontSize: 16,
    color: theme.ink,
  },
  send: { minHeight: 46, borderRadius: 23, paddingHorizontal: 22, justifyContent: "center" },
  closed: { opacity: 0.5 },
  sendText: { color: theme.onAccent, fontSize: 16, fontWeight: "600" },
});
