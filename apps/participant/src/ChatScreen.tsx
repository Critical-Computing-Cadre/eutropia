import { type Group, MAX_MESSAGE_LENGTH } from "@eutropia/core";
import { useRef, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { nameOf, statusOf } from "./chat";
import { MessageContent } from "./MessageContent";
import { Suggestions } from "./Suggestions";
import { useTexts } from "./texts";
import { theme } from "./theme";
import { inStage } from "./timeline";
import { useKeyboardHeight } from "./useKeyboardHeight";
import type { Chat } from "./useSocket";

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
  /** A scripted round's group: its name heads the chat, and each member's is over their words. */
  group?: Group | null;
  /** A member's question's quick replies, while it waits for an answer. */
  quick?: { key: string; text: string }[];
}) {
  const group = props.group ?? null;
  const { chat } = props;
  const texts = useTexts();
  const keyboard = useKeyboardHeight();
  const [draft, setDraft] = useState("");
  // The suggestion pressed into the box, while the box still holds what it put there or a change
  // to it. And the set already answered: once something is sent, that set is spent.
  const [picked, setPicked] = useState<{ id: string; index: number } | null>(null);
  const [spent, setSpent] = useState<string | null>(null);
  // Quick replies go as soon as one is tapped, before the server says it's answered.
  const quick = props.quick ?? [];
  // Which question's replies these are: a later round's may have the same keys.
  const quickSet = `${props.stage}:${quick.map((reply) => reply.key).join(" ")}`;
  const [tapped, setTapped] = useState<string | null>(null);
  const showQuick = props.open && quick.length > 0 && tapped !== quickSet;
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
        <Text style={styles.name}>{group ? group.name : nameOf(chat.partners, texts)}</Text>
        {chat.partners.some((partner) => partner.agent) && (
          <Text style={[styles.ai, { color: props.accent }]} testID="partner-ai">
            {texts.aiBadge}
          </Text>
        )}
        {showStatus && (
          <Text style={styles.status} testID="partner-status">
            {statusOf(chat.partners, chat.features, texts)}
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
              {group && !item.mine && item.from && group.cast[item.from] && (
                <Text style={[styles.member, { color: props.accent }]} testID="member-name">
                  {group.cast[item.from]?.name}
                </Text>
              )}
              <MessageContent
                content={item.content}
                onImage={(open) => {
                  if (item.messageId) chat.noteImage(item.messageId, open);
                }}
              />
              {item.text !== "" && (
                <Text
                  style={[styles.text, item.mine && item.state !== "failed" && styles.textMine]}
                >
                  {item.text}
                </Text>
              )}
            </View>
            {item.label !== null && item.state === "shown" && (
              <Text style={styles.under} testID="message-label">
                {item.label}
              </Text>
            )}
            {item.state === "failed" && (
              <Text style={[styles.under, styles.failed]} testID="not-sent">
                {texts.notSent}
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
      {showQuick && (
        <View style={styles.quick} testID="quick-replies">
          {quick.map((reply) => (
            <Pressable
              key={reply.key}
              testID={`quick-${reply.key}`}
              accessibilityRole="button"
              onPress={() => {
                setTapped(quickSet);
                chat.quick(props.stage, reply.key);
              }}
              style={({ pressed }) => [
                styles.quickButton,
                { borderColor: props.accent },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.quickText, { color: props.accent }]} numberOfLines={2}>
                {reply.text}
              </Text>
            </Pressable>
          ))}
        </View>
      )}
      <View style={styles.composer}>
        <TextInput
          testID="message-input"
          style={[styles.input, !props.open && styles.closed]}
          value={draft}
          onChangeText={change}
          editable={props.open}
          maxLength={MAX_MESSAGE_LENGTH}
          placeholder={props.open ? texts.messagePlaceholder : texts.messageClosed}
          placeholderTextColor={theme.muted}
          accessibilityLabel={texts.messageLabel}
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
          <Text style={styles.sendText}>{texts.send}</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  quick: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingTop: 10, paddingHorizontal: 20 },
  quickButton: {
    minHeight: 44,
    maxWidth: 320,
    paddingHorizontal: 16,
    justifyContent: "center",
    borderRadius: 18,
    borderWidth: 1,
    backgroundColor: theme.surface,
  },
  quickText: { fontSize: 15, fontWeight: "600" },
  pressed: { opacity: 0.7 },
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
  member: { fontSize: 13, fontWeight: "600", marginBottom: 2 },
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
