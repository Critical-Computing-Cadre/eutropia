import { type Flow, fill, type Texts } from "@eutropia/core";
import { type ReactNode, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { clockText, roundLabel, secondsLeft } from "./flow";
import { useTexts } from "./texts";
import { theme } from "./theme";

/** The steady clock: it only goes forward, whatever happens to the device's date and time. */
export function steadyNow(): number {
  return performance.now();
}

export interface ToldFlow extends Flow {
  /** The steady clock's reading when this arrived. */
  receivedAt: number;
}

/** Whole seconds left in the activity on screen, or null if there's no end to count down to. */
export function useSecondsLeft(flow: ToldFlow | null): number | null {
  const endsAt = flow?.view.kind === "activity" ? flow.view.endsAt : null;
  const [, tick] = useState(0);
  useEffect(() => {
    if (!endsAt) return;
    const timer = setInterval(() => tick((count) => count + 1), 250);
    return () => clearInterval(timer);
  }, [endsAt]);
  if (!flow || !endsAt) return null;
  return secondsLeft(endsAt, flow.now, flow.receivedAt, steadyNow());
}

/** Shown for the last half minute, so the end doesn't come as a surprise. */
const NEARLY_OVER = 30;

/** What the strip under the bar says about a partner who isn't there. Empty if they are. */
function partnerText(
  flow: ToldFlow | null,
  at: number,
  texts: Texts,
): { id: string; text: string } | null {
  const partner = flow?.partner;
  if (!flow || !partner || partner.state === "here" || flow.view.kind === "end") return null;
  if (partner.state === "gone") {
    return { id: "partner-gone", text: texts.partnerGone };
  }
  const left = secondsLeft(partner.until, flow.now, flow.receivedAt, at);
  return {
    id: "partner-away",
    text: fill(texts.partnerAway, { time: clockText(left) }),
  };
}

/**
 * The frame every screen sits in: the study's title, where someone is, the timer, what's become
 * of a partner who isn't there, and the two things anyone can do at any time: report a problem
 * and leave the study. On a narrow screen those two are behind one button.
 */
export function Shell(props: {
  title: string;
  /**
   * No top bar: the screen draws its own header, with Report and Leave in its menu, as the
   * Messenger template's chat list and group chat do.
   */
  bare?: boolean;
  flow: ToldFlow | null;
  connected: boolean;
  /** The server couldn't do the last thing asked. */
  failed: boolean;
  /** What the report link says: "Report your partner" in a chat that a report ends. */
  reportLabel: string;
  /** One line above the stage, after a move the study explains. Null when there's none. */
  notice: string | null;
  onReport(): void;
  onLeave(): void;
  /** A dialog over everything, if one is open. */
  over?: ReactNode;
  children: ReactNode;
}) {
  const texts = useTexts();
  const { width } = useWindowDimensions();
  const wide = width >= theme.narrow;
  const left = useSecondsLeft(props.flow);
  const view = props.flow?.view;
  const [menu, setMenu] = useState(false);
  // Counting stages only helps where there's something to finish: not while waiting, not in the
  // chat, not at the end. A round, and its score, say which round instead.
  const counted =
    view &&
    view.of > 1 &&
    !["activity", "end", "lobby", "waiting", "told", "score"].includes(view.kind);
  const round = view ? roundLabel(view, texts) : null;
  // Someone whose part is over has nothing left to leave.
  const canLeave = view !== undefined && view.kind !== "end";

  // The strip counts down, so it's drawn again while there's a partner to wait for.
  const waitingFor = props.flow?.partner?.state === "away";
  const [, tick] = useState(0);
  useEffect(() => {
    if (!waitingFor) return;
    const timer = setInterval(() => tick((count) => count + 1), 500);
    return () => clearInterval(timer);
  }, [waitingFor]);
  const partner = partnerText(props.flow, steadyNow(), texts);

  const act = (what: () => void) => () => {
    setMenu(false);
    what();
  };

  return (
    <View style={styles.screen}>
      {!props.bare && (
        <View style={styles.bar}>
          <View style={[styles.titles, !wide && styles.titlesNarrow]}>
            <Text style={styles.title} numberOfLines={1} accessibilityRole="header">
              {props.title}
            </Text>
            {counted && (
              <Text style={styles.step} testID="step">
                {fill(texts.stepOf, { step: view.step, of: view.of })}
              </Text>
            )}
            {round && (
              <Text style={styles.step} testID="round-label">
                {round}
              </Text>
            )}
          </View>
          <View style={styles.right}>
            {left !== null && (
              <Text
                testID="timer"
                accessibilityRole="timer"
                style={[styles.timer, left <= NEARLY_OVER && styles.timerSoon]}
              >
                {fill(texts.timeLeft, { time: clockText(left) })}
              </Text>
            )}
            {wide ? (
              <>
                <Pressable
                  testID="report-button"
                  accessibilityRole="button"
                  onPress={props.onReport}
                >
                  <Text style={styles.quiet}>{props.reportLabel}</Text>
                </Pressable>
                {canLeave && (
                  <Pressable
                    testID="leave-button"
                    accessibilityRole="button"
                    onPress={props.onLeave}
                  >
                    <Text style={styles.quiet}>{texts.leaveStudy}</Text>
                  </Pressable>
                )}
              </>
            ) : (
              <Pressable
                testID="more-button"
                accessibilityRole="button"
                accessibilityLabel={texts.moreMenu}
                accessibilityState={{ expanded: menu }}
                onPress={() => setMenu((open) => !open)}
                style={styles.more}
              >
                <Text style={styles.moreDots}>•••</Text>
              </Pressable>
            )}
          </View>
        </View>
      )}
      {menu && !wide && !props.bare && (
        <View style={styles.menu} testID="more-menu">
          <Pressable
            testID="report-button"
            accessibilityRole="button"
            style={styles.menuItem}
            onPress={act(props.onReport)}
          >
            <Text style={styles.menuText}>{props.reportLabel}</Text>
          </Pressable>
          {canLeave && (
            <Pressable
              testID="leave-button"
              accessibilityRole="button"
              style={styles.menuItem}
              onPress={act(props.onLeave)}
            >
              <Text style={[styles.menuText, styles.menuDanger]}>{texts.leaveStudy}</Text>
            </Pressable>
          )}
        </View>
      )}
      <Text
        testID="connection"
        style={[styles.strip, !props.connected && props.flow !== null && styles.stripOn]}
      >
        {props.connected || props.flow === null ? "" : texts.reconnecting}
      </Text>
      {props.failed && props.connected && (
        <Text testID="failed" style={[styles.strip, styles.stripOn]} accessibilityRole="alert">
          {texts.failed}
        </Text>
      )}
      {partner && (
        <Text
          testID={partner.id}
          style={[styles.strip, styles.stripOn, styles.stripBig]}
          accessibilityRole="alert"
        >
          {partner.text}
        </Text>
      )}
      {props.notice && (
        <Text testID="notice" style={styles.notice} accessibilityRole="alert">
          {props.notice}
        </Text>
      )}
      <View style={styles.body}>{props.children}</View>
      {props.over}
    </View>
  );
}

/** A white card in the middle of the screen, for pages, questions and waiting. */
export function Card(props: { children: ReactNode; testID: string }) {
  return (
    <View style={styles.card} testID={props.testID}>
      {props.children}
    </View>
  );
}

/** The one main button on a screen. */
export function MainButton(props: {
  label: string;
  accent: string;
  onPress(): void;
  testID?: string;
  /** Off until there's something to press it for. */
  disabled?: boolean;
}) {
  return (
    <Pressable
      testID={props.testID ?? "continue-button"}
      accessibilityRole="button"
      onPress={props.onPress}
      disabled={props.disabled}
      accessibilityState={{ disabled: props.disabled === true }}
      style={({ pressed }) => [
        styles.button,
        { backgroundColor: props.accent },
        pressed && styles.pressed,
        props.disabled && styles.off,
      ]}
    >
      <Text style={styles.buttonText}>{props.label}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  notice: {
    alignSelf: "center",
    width: "100%",
    maxWidth: theme.column,
    marginTop: 12,
    paddingVertical: 10,
    paddingHorizontal: 14,
    fontSize: 15,
    lineHeight: 22,
    color: theme.answerInk,
    backgroundColor: theme.tint,
    borderRadius: 8,
  },
  screen: { flex: 1, backgroundColor: theme.ground },
  bar: {
    minHeight: 56,
    paddingHorizontal: 20,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    backgroundColor: theme.surface,
    borderBottomWidth: 1,
    borderBottomColor: theme.line,
  },
  titles: { flexDirection: "row", alignItems: "baseline", gap: 14, flexShrink: 1 },
  title: { fontSize: 16, fontWeight: "600", color: theme.ink, flexShrink: 1 },
  step: { fontSize: 14, color: theme.muted },
  right: { flexDirection: "row", alignItems: "center", gap: 18 },
  timer: {
    paddingVertical: 7,
    paddingHorizontal: 14,
    borderRadius: 18,
    overflow: "hidden",
    backgroundColor: theme.tint,
    color: theme.ink,
    fontSize: 15,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  timerSoon: { backgroundColor: theme.warnGround, color: theme.warnInk },
  quiet: { fontSize: 14, color: theme.muted, paddingVertical: 12 },
  titlesNarrow: { flexDirection: "column", alignItems: "flex-start", gap: 0 },
  more: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.theirs,
  },
  moreDots: { fontSize: 16, color: theme.ink, letterSpacing: 1 },
  menu: {
    position: "absolute",
    top: 60,
    right: 8,
    zIndex: 5,
    width: 220,
    padding: 6,
    backgroundColor: theme.surface,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.line,
  },
  menuItem: { minHeight: 46, paddingHorizontal: 14, justifyContent: "center" },
  menuText: { fontSize: 16, color: theme.ink },
  menuDanger: { color: theme.dangerInk },
  stripBig: { fontSize: 15, lineHeight: 22, paddingVertical: 12, paddingHorizontal: 20 },
  strip: { fontSize: 13, textAlign: "center", color: theme.warnInk, height: 0 },
  stripOn: { height: "auto", paddingVertical: 7, backgroundColor: theme.warnGround },
  body: { flex: 1, alignItems: "center" },
  card: {
    width: "100%",
    maxWidth: 640,
    marginTop: 28,
    padding: 32,
    gap: 24,
    backgroundColor: theme.surface,
    borderRadius: theme.radius,
    borderWidth: 1,
    borderColor: theme.line,
  },
  button: {
    alignSelf: "flex-end",
    minHeight: 46,
    paddingHorizontal: 26,
    borderRadius: 23,
    justifyContent: "center",
  },
  pressed: { opacity: 0.85 },
  off: { opacity: 0.45 },
  buttonText: { color: theme.onAccent, fontSize: 16, fontWeight: "600" },
});
