import { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated,
  Image,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { serverUrl } from "../config";
import { steadyNow } from "../Shell";
import { useTexts } from "../texts";
import { ON_PICTURE, theme } from "../theme";
import type { Bubble as Shown } from "../timeline";
import { BackIcon, DownIcon, ForwardIcon, TicksIcon } from "./Icons";
import { clockOf, type Ticks, tickState } from "./look";

/**
 * One message in the Messenger look (mockup screens 1 and 3): the member's name in their colour
 * on the first of a run, "Forwarded" above what was forwarded, an image filling the bubble or a
 * link card, the words, and the time in the corner.
 */
export function Bubble(props: {
  bubble: Shown;
  /** The member's name and colour, on the first bubble of their run. */
  name: { text: string; ink: string } | null;
  /** Who sent it, for the image viewer's title. */
  sender: string;
  /** The server's time when the app's steady clock read `receivedAt`, for the ticks. */
  clock: { now: string; receivedAt: number } | null;
  onImage(open: boolean): void;
  /** The message's reactions now, which show as a badge on its corner. */
  reactions?: { seat: string; emoji: string }[];
  /** The message it quotes, as the bubble shows it. A tap goes back to that message. */
  quote?: { name: string; ink: string; text: string } | null;
  onQuote?(): void;
  /** Opens the action menu, by holding the message or its button on hover. Null for none. */
  onActions?: (() => void) | null;
  /** Swiping the message to the right replies to it. Null where it can't be. */
  onSwipe?: (() => void) | null;
  /** A tap on its card: opens the card's article, or says links don't open. */
  onCard?: (() => void) | null;
  /** The arrow beside a picture or a card, which forwards it. Null for none. */
  onForward?: (() => void) | null;
}) {
  const texts = useTexts();
  const { bubble } = props;
  const content = bubble.content;
  const time = clockOf(bubble.sentAt);
  const media = content?.image ?? content?.card ?? null;
  // The hover button stays a moment after the pointer leaves the bubble, and while it's on the
  // button: moving onto the button counts as leaving the bubble.
  const [hover, setHover] = useState(false);
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverIn = () => {
    if (leaving.current) clearTimeout(leaving.current);
    setHover(true);
  };
  const hoverOut = () => {
    if (leaving.current) clearTimeout(leaving.current);
    leaving.current = setTimeout(() => setHover(false), 300);
  };
  useEffect(
    () => () => {
      if (leaving.current) clearTimeout(leaving.current);
    },
    [],
  );
  const swipe = useSwipe(props.onSwipe ?? null);
  const badge = badgeOf(props.reactions ?? []);
  const drawn = (
    <Animated.View
      style={[styles.holder, { transform: [{ translateX: swipe.dx }] }]}
      {...swipe.handlers}
    >
      <Pressable
        testID={bubble.mine ? "bubble-mine" : "bubble-theirs"}
        nativeID={bubble.messageId ? `message-${bubble.messageId}` : undefined}
        onLongPress={props.onActions ?? undefined}
        delayLongPress={400}
        onHoverIn={hoverIn}
        onHoverOut={hoverOut}
        accessibilityActions={props.onActions ? [{ name: "longpress" }] : undefined}
        onAccessibilityAction={() => props.onActions?.()}
        style={[
          styles.bubble,
          bubble.mine ? styles.mine : styles.theirs,
          media !== null && styles.wide,
          bubble.state === "sending" && styles.sending,
          badge !== null && styles.reacted,
        ]}
      >
        {props.name && (
          <Text style={[styles.name, { color: props.name.ink }]} testID="member-name">
            {props.name.text}
          </Text>
        )}
        {props.quote && (
          <Pressable
            testID="bubble-quote"
            onPress={props.onQuote}
            accessibilityRole="link"
            style={[styles.quote, { borderLeftColor: props.quote.ink }]}
          >
            <Text style={[styles.quoteName, { color: props.quote.ink }]}>{props.quote.name}</Text>
            <Text style={styles.quoteText} numberOfLines={2}>
              {props.quote.text}
            </Text>
          </Pressable>
        )}
        {content && content.marks.length > 0 && (
          <Text style={styles.forwarded} testID="message-forwarded">
            ↪ {content.marks.includes("forwarded-many") ? texts.forwardedMany : texts.forwarded}
          </Text>
        )}
        {content?.image && (
          <Picture
            url={serverUrl() + content.image.url}
            sender={props.sender}
            time={time}
            onOpen={props.onImage}
          />
        )}
        {content?.card && (
          <Pressable
            style={styles.card}
            testID="message-card"
            accessibilityRole="link"
            disabled={!props.onCard}
            onPress={props.onCard ?? undefined}
          >
            {content.card.imageUrl && (
              <Image
                source={{ uri: serverUrl() + content.card.imageUrl }}
                style={styles.cardImage}
              />
            )}
            <View style={styles.cardWords}>
              <Text style={styles.cardTitle}>{content.card.title}</Text>
              {content.card.line !== "" && <Text style={styles.cardLine}>{content.card.line}</Text>}
              <Text style={styles.cardSite}>{content.card.site}</Text>
            </View>
          </Pressable>
        )}
        <View style={styles.foot}>
          {bubble.text !== "" && <Text style={styles.text}>{bubble.text}</Text>}
          <View style={styles.corner}>
            <Text style={styles.time} testID="bubble-time">
              {time}
            </Text>
            {bubble.mine && bubble.ticks && props.clock && (
              <TickMark ticks={bubble.ticks} clock={props.clock} />
            )}
          </View>
        </View>
        {bubble.state === "failed" && (
          <Text style={styles.failed} testID="not-sent">
            {texts.notSent}
          </Text>
        )}
        {badge !== null && (
          <Text
            testID="reaction-badge"
            style={[styles.badge, bubble.mine ? styles.badgeMine : styles.badgeTheirs]}
          >
            {badge}
          </Text>
        )}
        {hover && props.onActions && CAN_HOVER && (
          <Pressable
            testID="message-actions"
            accessibilityRole="button"
            accessibilityLabel={texts.messageActions}
            onPress={props.onActions}
            style={styles.actions}
          >
            <DownIcon colour={theme.muted} size={18} />
          </Pressable>
        )}
      </Pressable>
    </Animated.View>
  );
  if (!props.onForward || media === null) return drawn;
  // Beside a member's picture or card, as in the apps people know (mockup screen 1).
  return (
    <View style={styles.withArrow}>
      {drawn}
      <Pressable
        testID="forward-arrow"
        accessibilityRole="button"
        accessibilityLabel={texts.forward}
        onPress={props.onForward}
        style={styles.arrow}
      >
        <ForwardIcon colour={theme.muted} />
      </Pressable>
    </View>
  );
}

/**
 * Whether this device has a pointer that hovers: a computer's mouse. A phone's tap can leave a
 * hover behind it, so the hover button is only ever shown where hovering is real.
 */
const CAN_HOVER =
  Platform.OS === "web" &&
  typeof window !== "undefined" &&
  window.matchMedia?.("(hover: hover)").matches === true;

/** A message's reactions as its badge: each emoji once, then how many if more than one. */
export function badgeOf(reactions: { emoji: string }[]): string | null {
  if (reactions.length === 0) return null;
  const emoji = [...new Set(reactions.map((reaction) => reaction.emoji))].join("");
  return reactions.length > 1 ? `${emoji} ${reactions.length}` : emoji;
}

/** How far a message is dragged right before letting go replies to it. */
const SWIPE_REPLY = 50;

/**
 * Dragging a message to the right, which springs back, and replies once it's gone far enough.
 * Only a mostly sideways drag counts, so the chat still scrolls.
 */
function useSwipe(onSwipe: (() => void) | null) {
  const dx = useRef(new Animated.Value(0)).current;
  const latest = useRef(onSwipe);
  latest.current = onSwipe;
  const handlers = useMemo(() => {
    const back = () => Animated.spring(dx, { toValue: 0, useNativeDriver: false }).start();
    return PanResponder.create({
      onMoveShouldSetPanResponder: (_, move) =>
        latest.current !== null && move.dx > 10 && Math.abs(move.dy) < Math.abs(move.dx) / 2,
      onPanResponderMove: (_, move) => dx.setValue(Math.max(0, Math.min(move.dx, 80))),
      onPanResponderRelease: (_, move) => {
        if (move.dx >= SWIPE_REPLY) latest.current?.();
        back();
      },
      onPanResponderTerminate: back,
    }).panHandlers;
  }, [dx]);
  return { dx, handlers };
}

/** The ticks after the time on the person's own message, which change when the server said. */
function TickMark(props: { ticks: Ticks; clock: { now: string; receivedAt: number } }) {
  const texts = useTexts();
  const [at, setAt] = useState(steadyNow);
  const { state, nextInMs } = tickState(props.ticks, props.clock.now, props.clock.receivedAt, at);
  useEffect(() => {
    if (nextInMs === null) return;
    const timer = setTimeout(() => setAt(steadyNow()), Math.max(0, nextInMs) + 50);
    return () => clearTimeout(timer);
  }, [nextInMs]);
  const label = { sent: texts.ticksSent, delivered: texts.ticksDelivered, read: texts.ticksRead };
  return (
    <View testID="ticks" accessibilityLabel={label[state]} accessible>
      <TicksIcon colour={state === "read" ? theme.tick : theme.muted} two={state !== "sent"} />
    </View>
  );
}

/** An image in a bubble, at its own shape, that opens full screen with who sent it and when. */
function Picture(props: {
  url: string;
  sender: string;
  time: string;
  onOpen(open: boolean): void;
}) {
  const texts = useTexts();
  const [ratio, setRatio] = useState(4 / 3);
  const [open, setOpen] = useState(false);
  const show = (next: boolean) => {
    setOpen(next);
    props.onOpen(next);
  };
  return (
    <>
      <Pressable
        onPress={() => show(true)}
        accessibilityRole="imagebutton"
        accessibilityLabel={texts.openImage}
        testID="message-image"
      >
        <Image
          source={{ uri: props.url }}
          style={[styles.image, { aspectRatio: ratio }]}
          onLoad={(event) => {
            const { width, height } = event.nativeEvent.source ?? {};
            if (width && height) setRatio(width / height);
          }}
        />
      </Pressable>
      <Modal visible={open} transparent={false} onRequestClose={() => show(false)}>
        <View style={styles.full} testID="image-viewer">
          <View style={styles.fullTop}>
            <Pressable
              onPress={() => show(false)}
              style={styles.close}
              testID="image-close"
              accessibilityRole="button"
              accessibilityLabel={texts.close}
            >
              <BackIcon colour={ON_PICTURE} />
            </Pressable>
            <View>
              <Text style={styles.fullName}>{props.sender}</Text>
              <Text style={styles.fullTime}>{props.time}</Text>
            </View>
          </View>
          <Image source={{ uri: props.url }} style={styles.fullImage} resizeMode="contain" />
        </View>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  holder: { maxWidth: "100%" },
  withArrow: { flexDirection: "row", alignItems: "center", gap: 6 },
  arrow: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.head,
  },
  bubble: {
    // Holding a message opens its menu, and doesn't select its words.
    userSelect: "none",
    maxWidth: "100%",
    paddingVertical: 6,
    paddingHorizontal: 9,
    borderRadius: 12,
    shadowColor: "#000",
    shadowOpacity: 0.06,
    shadowRadius: 1,
    shadowOffset: { width: 0, height: 1 },
  },
  theirs: { backgroundColor: theme.theirs },
  mine: { backgroundColor: theme.mine },
  wide: { width: 250 },
  sending: { opacity: 0.6 },
  reacted: { marginBottom: 12 },
  badge: {
    position: "absolute",
    bottom: -12,
    fontSize: 13,
    backgroundColor: theme.head,
    borderRadius: 10,
    overflow: "hidden",
    paddingHorizontal: 5,
    paddingVertical: 1,
    borderWidth: 1,
    borderColor: theme.line,
    color: theme.ink,
  },
  badgeTheirs: { left: 8 },
  badgeMine: { right: 8 },
  actions: {
    position: "absolute",
    top: 0,
    right: 0,
    width: 32,
    height: 28,
    alignItems: "center",
    justifyContent: "center",
  },
  quote: {
    borderLeftWidth: 3,
    borderRadius: 6,
    backgroundColor: "rgba(127,127,127,0.12)",
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 4,
  },
  quoteName: { fontSize: 12.5, fontWeight: "600" },
  quoteText: { fontSize: 13, color: theme.muted },
  name: { fontSize: 13, fontWeight: "600", marginBottom: 2 },
  forwarded: { fontSize: 12, fontStyle: "italic", color: theme.muted, marginBottom: 3 },
  foot: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-end", columnGap: 10 },
  text: { fontSize: 15.5, lineHeight: 21, color: theme.ink, flexShrink: 1 },
  corner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 3,
    marginLeft: "auto",
    marginBottom: -2,
  },
  time: { fontSize: 11, color: theme.muted },
  failed: { fontSize: 12, color: theme.dangerInk, fontWeight: "600", marginTop: 2 },
  image: { width: "100%", borderRadius: 8, marginVertical: 2 },
  card: {
    borderRadius: 8,
    overflow: "hidden",
    backgroundColor: "rgba(127,127,127,0.10)",
    marginVertical: 2,
  },
  cardImage: { width: "100%", height: 110 },
  cardWords: { paddingHorizontal: 8, paddingVertical: 6, gap: 2 },
  cardTitle: { fontWeight: "600", fontSize: 14, color: theme.ink },
  cardLine: { fontSize: 13, color: theme.muted },
  cardSite: { fontSize: 12, color: theme.muted },
  full: { flex: 1, backgroundColor: "#000000" },
  fullTop: { flexDirection: "row", alignItems: "center", gap: 6, padding: 6 },
  close: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  fullName: { color: "#FFFFFF", fontSize: 15, fontWeight: "600" },
  fullTime: { color: "#9CA3AF", fontSize: 12 },
  fullImage: { flex: 1, margin: 12 },
});
