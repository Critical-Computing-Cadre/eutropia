import { type FlowView, fill, MAX_MESSAGE_LENGTH } from "@eutropia/core";
import { Fragment, useEffect, useRef, useState } from "react";
import { FlatList, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useTexts } from "../texts";
import { avatarGround, GROUP_GROUND, memberInk, ON_PICTURE, theme } from "../theme";
import { inStage, type Quote, type Bubble as Shown } from "../timeline";
import { type Chat, newClientId } from "../useSocket";
import { ActionMenu } from "./ActionMenu";
import { type Article, ArticlePage } from "./ArticlePage";
import { Bubble } from "./Bubble";
import { Face } from "./ChatList";
import { ForwardSheet } from "./ForwardSheet";
import { BackIcon, CloseIcon, DownIcon, PhoneIcon, SendIcon, VideoIcon } from "./Icons";
import { membersLine, quoteOf, quoteWords, runsOf, unreadAfter } from "./look";
import { Menu } from "./Menu";
import { useVisibleArea } from "./useVisibleArea";

type Activity = Extract<FlowView, { kind: "activity" }>;

/** How close to the bottom counts as being there, in pixels. */
const AT_BOTTOM = 40;
/**
 * The page element a list scrolls in. FlatList's own scrollToEnd goes to the length it last
 * measured, which lags a new line by one change, so the element is scrolled directly.
 */
function scrollerOf(list: FlatList | null): HTMLElement | null {
  const node = list?.getScrollableNode();
  return node && "scrollTop" in node ? (node as HTMLElement) : null;
}

/** How long "Calling isn't available" stays up. */
const NOTICE_MS = 2000;

/**
 * A scripted round's group chat in the Messenger look (Messenger template design §3, mockup
 * screen 1). The header names the group and its members, or who's typing, with call buttons
 * that only say calls aren't available. The members' bubbles are grouped into runs. No timer
 * shows. It's drawn to the part of the screen the keyboard leaves, so the box stays in view.
 */
export function GroupChat(props: {
  chat: Chat;
  view: Activity;
  accent: string;
  open: boolean;
  reportLabel: string;
  onReport(): void;
  onLeave(): void;
}) {
  const { chat, view } = props;
  const texts = useTexts();
  const area = useVisibleArea();
  const group = view.group;
  const cast = group?.cast ?? {};
  const seats = Object.keys(cast);
  const bubbles = inStage(chat.timeline, view.key);
  const runs = runsOf(bubbles);
  const typing = chat.partners.find((partner) => partner.typing && cast[partner.seat]);

  const clock = chat.flow ? { now: chat.flow.now, receivedAt: chat.flow.receivedAt } : null;
  // The action menu's message, and the message a reply being written quotes.
  const canReact = chat.features?.reactions === true;
  const canReply = chat.features?.replies === true;
  const canForward = chat.features?.forward === true && view.chats.length > 0;
  const [acting, setActing] = useState<Shown | null>(null);
  // The message being forwarded, and a card's article being read, if any.
  const [forwarding, setForwarding] = useState<{ messageId: string; clientId: string } | null>(
    null,
  );
  const [reading, setReading] = useState<{ messageId: string; article: Article } | null>(null);
  const [replying, setReplying] = useState<Quote | null>(null);
  const quoteFor = (bubble: Shown): Quote | null => {
    const { messageId } = bubble;
    return messageId ? quoteOf({ ...bubble, messageId }) : null;
  };
  /** How a quote shows: whose message it was, in their colour, and its words. */
  const shownQuote = (quote: Quote) => {
    const at = seats.indexOf(quote.fromSeat);
    const member = cast[quote.fromSeat];
    const text = quoteWords(quote, texts.photo);
    return member
      ? { name: member.name, ink: memberInk(at), text }
      : { name: texts.you, ink: props.accent, text };
  };
  /** Goes back up to a quoted message, if it's in this chat. */
  const toMessage = (messageId: string) => {
    if (typeof document === "undefined") return;
    // The person has chosen to look up. It's a jump, not a glide: a glide's first frames are
    // still near the bottom, where a line arriving would pull them back down.
    away.current = true;
    document.getElementById(`message-${messageId}`)?.scrollIntoView({ block: "center" });
  };
  /** The actions a message has, or null: only a message the server has, with either on. */
  const actionsFor = (bubble: Shown) =>
    bubble.messageId && props.open && (canReact || canReply || canForward)
      ? () => setActing(bubble)
      : null;
  const openForward = (messageId: string) => {
    chat.noteForwardSheet(view.key, messageId, true);
    setForwarding({ messageId, clientId: newClientId() });
  };
  /** The arrow beside a member's picture or card. */
  const arrowFor = (bubble: Shown) => {
    const { messageId } = bubble;
    return messageId && props.open && canForward ? () => openForward(messageId) : null;
  };
  /** A tap on a card: its article, or a notice that links don't open in this study. */
  const cardFor = (bubble: Shown) => {
    const { messageId } = bubble;
    const article = bubble.content?.card?.article ?? null;
    if (!messageId) return null;
    return () => {
      if (view.links === "article" && article) {
        chat.noteArticle(view.key, messageId, null);
        setReading({ messageId, article });
      } else {
        setNotice({ id: "links-notice", text: texts.linksDontOpen });
      }
    };
  };
  const swipeFor = (bubble: Shown) => {
    const quote = quoteFor(bubble);
    return quote && props.open && canReply ? () => setReplying(quote) : null;
  };
  const [draft, setDraft] = useState("");
  // A short notice over the chat for two seconds: after a call button, a forward, or a card.
  const [notice, setNotice] = useState<{ id: string; text: string } | null>(null);
  // The names of the chats last forwarded to, for the notice once the server has it.
  const forwardedNames = useRef("");
  // Quick replies go as soon as one is tapped, before the server says it's answered.
  const quickSet = `${view.key}:${view.quick.map((reply) => reply.key).join(" ")}`;
  const [tapped, setTapped] = useState<string | null>(null);
  const showQuick = props.open && view.quick.length > 0 && tapped !== quickSet;

  // Kept at the newest message while the person is there. Scrolled up, nothing moves, and what
  // arrives is counted from the last message they'd seen.
  const list = useRef<FlatList>(null);
  const [seen, setSeen] = useState<string | null>(null);
  const unread = unreadAfter(bubbles, seen);
  const lastKey = bubbles.at(-1)?.key ?? null;
  const latest = useRef(lastKey);
  latest.current = lastKey;
  // Whether the person has scrolled up, read from the page's own scroll events. The list's
  // onScroll can't be used: React Native Web holds the first of a scroll back by 100 ms, and a
  // line arriving in that time would pull the person back down.
  const away = useRef(false);
  useEffect(() => {
    const node = scrollerOf(list.current);
    if (!node) return;
    const scrolled = () => {
      const bottom = node.scrollTop + node.clientHeight >= node.scrollHeight - AT_BOTTOM;
      away.current = !bottom;
      setSeen((was) => (bottom ? null : (was ?? latest.current)));
    };
    node.addEventListener("scroll", scrolled, { passive: true });
    return () => node.removeEventListener("scroll", scrolled);
  }, []);
  function toNewest() {
    away.current = false;
    setSeen(null);
    toEnd(true);
  }
  const toEnd = (smooth = false) => {
    const node = scrollerOf(list.current);
    // React Native Web puts its own scrollTo, which takes { x, y }, on the element: the
    // browser's is called instead.
    if (node) {
      (Element.prototype.scrollTo as (options: ScrollToOptions) => void).call(node, {
        top: node.scrollHeight,
        behavior: smooth ? "smooth" : "auto",
      });
    }
  };
  // How tall the messages were when last kept down, to tell whether the person was at the bottom
  // before a new line came. The scroll position is read now, not from the last scroll event,
  // which comes a frame after the scroll.
  const height = useRef(0);
  const newLine = () => {
    const node = scrollerOf(list.current);
    if (!node) return;
    const bottom = node.scrollTop + node.clientHeight >= height.current - AT_BOTTOM;
    if (bottom && !away.current) toEnd();
    height.current = node.scrollHeight;
  };
  // The keyboard opening shrinks the list without changing what's in it.
  const resized = () => {
    if (!away.current) toEnd();
  };

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), NOTICE_MS);
    return () => clearTimeout(timer);
  }, [notice]);
  // The server kept a forward: say so, with where it went.
  const forwardCount = chat.forwarded?.count ?? 0;
  const forwardedTo = texts.forwardedTo;
  useEffect(() => {
    if (forwardCount === 0) return;
    setNotice({
      id: "forwarded-notice",
      text: fill(forwardedTo, { chats: forwardedNames.current }),
    });
  }, [forwardCount, forwardedTo]);

  function call(video: boolean) {
    chat.call(view.key, video);
    setNotice({ id: "call-notice", text: texts.callUnavailable });
  }

  function change(text: string) {
    setDraft(text);
    chat.noteTyping(text.length > 0);
  }

  function submit() {
    const text = draft.trim();
    if (!text || !props.open) return;
    chat.send(text, undefined, replying ?? undefined);
    setDraft("");
    setReplying(null);
    away.current = false;
    setSeen(null);
  }

  const sub = typing
    ? fill(texts.typingNamed, { name: cast[typing.seat]?.name.split(/\s+/)[0] ?? "" })
    : membersLine(cast, texts.you);
  const place = area
    ? { position: "fixed" as "absolute", top: area.top, height: area.height }
    : null;

  return (
    <View style={[styles.screen, place]} testID="stage-activity">
      <View style={styles.header}>
        <View style={styles.back} accessible={false}>
          <BackIcon colour={theme.muted} />
        </View>
        <Face
          name={group?.name ?? ""}
          url={group?.avatarUrl ?? null}
          size={38}
          ground={GROUP_GROUND}
        />
        <View style={styles.titles}>
          <Text style={styles.groupName} numberOfLines={1} testID="group-name">
            {group?.name}
          </Text>
          <Text
            style={[styles.sub, typing && { color: props.accent }]}
            numberOfLines={1}
            testID={typing ? "group-typing" : "group-members"}
          >
            {sub}
          </Text>
        </View>
        <Pressable
          testID="call-video"
          accessibilityRole="button"
          accessibilityLabel={texts.videoCall}
          onPress={() => call(true)}
          style={styles.icon}
        >
          <VideoIcon colour={theme.muted} />
        </Pressable>
        <Pressable
          testID="call-voice"
          accessibilityRole="button"
          accessibilityLabel={texts.voiceCall}
          onPress={() => call(false)}
          style={styles.icon}
        >
          <PhoneIcon colour={theme.muted} />
        </Pressable>
        <Menu reportLabel={props.reportLabel} onReport={props.onReport} onLeave={props.onLeave} />
      </View>

      <View style={styles.body}>
        <FlatList
          testID="message-list"
          ref={list}
          data={bubbles}
          keyExtractor={(bubble) => bubble.key}
          contentContainerStyle={styles.list}
          onContentSizeChange={newLine}
          onLayout={resized}
          ListHeaderComponent={
            <View style={styles.scene}>
              {(group?.before ?? []).map((said) =>
                said.kind === "date" ? (
                  <Text key={`date:${said.text}`} style={styles.chip} testID="chip-date">
                    {said.text}
                  </Text>
                ) : (
                  <Text key={`system:${said.text}`} style={styles.system} testID="system-line">
                    {said.text}
                  </Text>
                ),
              )}
            </View>
          }
          ListFooterComponent={
            typing ? (
              <View style={styles.run}>
                <Face
                  name={cast[typing.seat]?.name ?? ""}
                  url={cast[typing.seat]?.avatarUrl ?? null}
                  size={28}
                  ground={avatarGround(seats.indexOf(typing.seat))}
                />
                <View style={styles.typing} testID="typing-bubble">
                  {[0.6, 0.85, 0.45].map((opacity) => (
                    <View key={opacity} style={[styles.dot, { opacity }]} />
                  ))}
                </View>
              </View>
            ) : undefined
          }
          renderItem={({ item, index }) => {
            const run = runs[index] ?? { first: true, last: true };
            const at = item.from ? seats.indexOf(item.from) : -1;
            const member = item.from ? cast[item.from] : undefined;
            return (
              <Fragment>
                {unread.first === item.key && (
                  <Text style={styles.unread} testID="unread-line">
                    {unread.count === 1
                      ? texts.unreadOne
                      : fill(texts.unreadMany, { count: unread.count })}
                  </Text>
                )}
                {item.mine ? (
                  <View style={[styles.mineRow, run.first && styles.gap]}>
                    <Bubble
                      bubble={item}
                      name={null}
                      sender={texts.you}
                      clock={clock}
                      onImage={() => {}}
                      reactions={item.messageId ? chat.reactions[item.messageId] : undefined}
                      quote={item.replyTo ? shownQuote(item.replyTo) : null}
                      onQuote={() => item.replyTo && toMessage(item.replyTo.messageId)}
                      onActions={actionsFor(item)}
                      onSwipe={swipeFor(item)}
                    />
                  </View>
                ) : (
                  <View style={[styles.run, run.first && styles.gap]}>
                    {run.last && member ? (
                      <View testID="member-avatar">
                        <Face
                          name={member.name}
                          url={member.avatarUrl}
                          size={28}
                          ground={avatarGround(at)}
                        />
                      </View>
                    ) : (
                      <View style={styles.spacer} />
                    )}
                    <View style={styles.stack}>
                      <Bubble
                        bubble={item}
                        name={
                          run.first && member ? { text: member.name, ink: memberInk(at) } : null
                        }
                        sender={member?.name ?? ""}
                        clock={clock}
                        onImage={(open) => {
                          if (item.messageId) chat.noteImage(item.messageId, open);
                        }}
                        reactions={item.messageId ? chat.reactions[item.messageId] : undefined}
                        quote={item.replyTo ? shownQuote(item.replyTo) : null}
                        onQuote={() => item.replyTo && toMessage(item.replyTo.messageId)}
                        onActions={actionsFor(item)}
                        onSwipe={swipeFor(item)}
                        onCard={cardFor(item)}
                        onForward={arrowFor(item)}
                      />
                    </View>
                  </View>
                )}
              </Fragment>
            );
          }}
        />
        {unread.count > 0 && (
          <Pressable
            testID="jump-button"
            accessibilityRole="button"
            accessibilityLabel={texts.jumpToNewest}
            onPress={toNewest}
            style={styles.jump}
          >
            <DownIcon colour={theme.muted} />
            <Text style={[styles.jumpCount, { backgroundColor: props.accent }]}>
              {unread.count}
            </Text>
          </Pressable>
        )}
        {notice && (
          <Text style={styles.notice} testID={notice.id} accessibilityRole="alert">
            {notice.text}
          </Text>
        )}
      </View>

      {showQuick && (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.quickRow}
          contentContainerStyle={styles.quick}
          testID="quick-replies"
        >
          {view.quick.map((reply) => (
            <Pressable
              key={reply.key}
              testID={`quick-${reply.key}`}
              accessibilityRole="button"
              onPress={() => {
                setTapped(quickSet);
                chat.quick(view.key, reply.key);
                away.current = false;
                setSeen(null);
              }}
              style={({ pressed }) => [
                styles.quickButton,
                { borderColor: props.accent },
                pressed && styles.pressed,
              ]}
            >
              <Text style={[styles.quickText, { color: props.accent }]} numberOfLines={1}>
                {reply.text}
              </Text>
            </Pressable>
          ))}
        </ScrollView>
      )}
      {replying && (
        <View style={styles.replying} testID="composer-quote">
          <View style={[styles.replyingQuote, { borderLeftColor: shownQuote(replying).ink }]}>
            <Text style={[styles.replyingName, { color: shownQuote(replying).ink }]}>
              {shownQuote(replying).name}
            </Text>
            <Text style={styles.replyingText} numberOfLines={2}>
              {quoteWords(replying, texts.photo)}
            </Text>
          </View>
          <Pressable
            testID="composer-quote-close"
            accessibilityRole="button"
            accessibilityLabel={texts.cancelReply}
            onPress={() => setReplying(null)}
            style={styles.icon}
          >
            <CloseIcon colour={theme.muted} />
          </Pressable>
        </View>
      )}
      {acting && (
        <ActionMenu
          mineSide={acting.mine}
          mine={
            (acting.messageId ? (chat.reactions[acting.messageId] ?? []) : []).find(
              (reaction) => !cast[reaction.seat],
            )?.emoji ?? null
          }
          reactions={canReact}
          replies={canReply}
          forward={canForward}
          onReact={(emoji) => {
            if (acting.messageId) chat.react(view.key, acting.messageId, emoji);
            setActing(null);
          }}
          onReply={() => {
            setReplying(quoteFor(acting));
            setActing(null);
          }}
          onForward={() => {
            if (acting.messageId) openForward(acting.messageId);
            setActing(null);
          }}
          onClose={() => setActing(null)}
        >
          <Bubble
            bubble={acting}
            name={
              acting.from && cast[acting.from]
                ? {
                    text: cast[acting.from]?.name ?? "",
                    ink: memberInk(seats.indexOf(acting.from)),
                  }
                : null
            }
            sender={acting.from ? (cast[acting.from]?.name ?? texts.you) : texts.you}
            clock={clock}
            onImage={() => {}}
            reactions={acting.messageId ? chat.reactions[acting.messageId] : undefined}
            quote={acting.replyTo ? shownQuote(acting.replyTo) : null}
          />
        </ActionMenu>
      )}
      {forwarding && (
        <ForwardSheet
          chats={view.chats}
          accent={props.accent}
          onSend={(keys) => {
            forwardedNames.current = view.chats
              .filter((other) => keys.includes(other.key))
              .map((other) => other.name)
              .join(", ");
            chat.forward(view.key, forwarding.messageId, forwarding.clientId, keys);
            setForwarding(null);
          }}
          onClose={() => {
            chat.noteForwardSheet(view.key, forwarding.messageId, false);
            setForwarding(null);
          }}
        />
      )}
      {reading && (
        <ArticlePage
          article={reading.article}
          accent={props.accent}
          onClose={(furthest) => {
            chat.noteArticle(view.key, reading.messageId, { furthest });
            setReading(null);
          }}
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
          placeholder={props.open ? texts.messagePlaceholder : texts.messageClosed}
          placeholderTextColor={theme.muted}
          accessibilityLabel={texts.messageLabel}
          onSubmitEditing={submit}
          submitBehavior="submit"
          returnKeyType="send"
        />
        {draft.trim() !== "" && (
          <Pressable
            testID="send-button"
            style={[styles.send, { backgroundColor: props.accent }]}
            onPress={submit}
            disabled={!props.open}
            accessibilityRole="button"
            accessibilityLabel={texts.send}
          >
            <SendIcon colour={ON_PICTURE} />
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    width: "100%",
    maxWidth: 520,
    alignSelf: "center",
    backgroundColor: theme.ground,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingVertical: 6,
    paddingLeft: 6,
    paddingRight: 2,
    backgroundColor: theme.head,
    borderBottomWidth: 1,
    borderBottomColor: theme.line,
  },
  back: { width: 28, alignItems: "center" },
  titles: { flex: 1, minWidth: 0, marginLeft: 4 },
  groupName: { fontSize: 16, fontWeight: "600", color: theme.ink },
  sub: { fontSize: 13, color: theme.muted },
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  body: { flex: 1 },
  list: { paddingHorizontal: 10, paddingVertical: 8, gap: 3 },
  scene: { alignItems: "center", gap: 4, marginBottom: 4 },
  chip: {
    backgroundColor: theme.chip,
    color: theme.muted,
    fontSize: 12,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 8,
    overflow: "hidden",
    marginTop: 6,
  },
  system: { color: theme.muted, fontSize: 12 },
  run: { flexDirection: "row", alignItems: "flex-end", gap: 6, maxWidth: "86%" },
  gap: { marginTop: 6 },
  spacer: { width: 28 },
  stack: { flexShrink: 1 },
  mineRow: { alignSelf: "flex-end", maxWidth: "80%" },
  typing: {
    flexDirection: "row",
    gap: 4,
    backgroundColor: theme.theirs,
    borderRadius: 12,
    paddingVertical: 12,
    paddingHorizontal: 12,
  },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.muted },
  unread: {
    alignSelf: "stretch",
    textAlign: "center",
    fontSize: 12,
    color: theme.ink,
    backgroundColor: theme.chip,
    paddingVertical: 4,
    marginVertical: 6,
    marginHorizontal: -10,
  },
  jump: {
    position: "absolute",
    right: 14,
    bottom: 12,
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: theme.head,
    alignItems: "center",
    justifyContent: "center",
    shadowColor: "#000",
    shadowOpacity: 0.2,
    shadowRadius: 4,
    shadowOffset: { width: 0, height: 1 },
  },
  jumpCount: {
    position: "absolute",
    top: -6,
    right: -4,
    color: "#FFFFFF",
    fontSize: 11,
    fontWeight: "600",
    borderRadius: 9,
    overflow: "hidden",
    paddingHorizontal: 5,
  },
  notice: {
    position: "absolute",
    alignSelf: "center",
    bottom: 16,
    backgroundColor: "#111827",
    color: "#FFFFFF",
    fontSize: 13,
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 16,
    overflow: "hidden",
  },
  quickRow: { flexGrow: 0 },
  quick: { gap: 8, paddingHorizontal: 10, paddingTop: 6 },
  quickButton: {
    minHeight: 44,
    justifyContent: "center",
    paddingHorizontal: 14,
    borderRadius: 22,
    borderWidth: 1,
    backgroundColor: theme.head,
  },
  quickText: { fontSize: 14.5 },
  pressed: { opacity: 0.7 },
  composer: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 10,
    paddingTop: 8,
    paddingBottom: 10,
  },
  input: {
    flex: 1,
    minHeight: 44,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 9,
    fontSize: 16,
    color: theme.ink,
    backgroundColor: theme.head,
  },
  closed: { opacity: 0.5 },
  send: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  replying: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    marginHorizontal: 10,
    marginTop: 8,
    paddingLeft: 8,
    borderRadius: 12,
    backgroundColor: theme.head,
  },
  replyingQuote: { flex: 1, borderLeftWidth: 3, paddingLeft: 8, paddingVertical: 4 },
  replyingName: { fontSize: 12.5, fontWeight: "600" },
  replyingText: { fontSize: 13, color: theme.muted },
});
