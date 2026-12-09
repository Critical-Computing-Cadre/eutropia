import { useEffect, useState } from "react";
import { Image, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { serverUrl } from "../config";
import { steadyNow } from "../Shell";
import { useTexts } from "../texts";
import { ON_PICTURE, theme } from "../theme";
import type { Bubble as Shown } from "../timeline";
import { BackIcon, TicksIcon } from "./Icons";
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
}) {
  const texts = useTexts();
  const { bubble } = props;
  const content = bubble.content;
  const time = clockOf(bubble.sentAt);
  const media = content?.image ?? content?.card ?? null;
  return (
    <View
      testID={bubble.mine ? "bubble-mine" : "bubble-theirs"}
      style={[
        styles.bubble,
        bubble.mine ? styles.mine : styles.theirs,
        media !== null && styles.wide,
        bubble.state === "sending" && styles.sending,
      ]}
    >
      {props.name && (
        <Text style={[styles.name, { color: props.name.ink }]} testID="member-name">
          {props.name.text}
        </Text>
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
        <View style={styles.card} testID="message-card">
          {content.card.imageUrl && (
            <Image source={{ uri: serverUrl() + content.card.imageUrl }} style={styles.cardImage} />
          )}
          <View style={styles.cardWords}>
            <Text style={styles.cardTitle}>{content.card.title}</Text>
            {content.card.line !== "" && <Text style={styles.cardLine}>{content.card.line}</Text>}
            <Text style={styles.cardSite}>{content.card.site}</Text>
          </View>
        </View>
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
    </View>
  );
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
  bubble: {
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
