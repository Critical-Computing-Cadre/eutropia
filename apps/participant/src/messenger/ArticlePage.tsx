import type { PageBlock } from "@eutropia/core";
import { useEffect, useRef } from "react";
import { Image, Modal, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Blocks } from "../Blocks";
import { serverUrl } from "../config";
import { useTexts } from "../texts";
import { theme } from "../theme";
import { BackIcon } from "./Icons";

export type Article = {
  headline: string;
  outlet: string;
  date: string;
  imageUrl: string | null;
  body: PageBlock[];
};

/**
 * A card's article (mockup screen 6): the study's made-up page, sliding over the chat like a
 * browser inside the app, with a back arrow. It says how far down it was read when it closes,
 * from 0 to 1, by the back arrow or by going away with the chat; the server times it.
 */
export function ArticlePage(props: {
  article: Article;
  accent: string;
  onClose(furthest: number): void;
}) {
  const texts = useTexts();
  const { article } = props;
  // How far down it's been seen: the bottom of the screen against the page's height.
  const furthest = useRef(0);
  const sizes = useRef({ screen: 0, page: 0 });
  const see = (bottom: number) => {
    const { page } = sizes.current;
    if (page <= 0) return;
    furthest.current = Math.max(furthest.current, Math.min(1, bottom / page));
  };
  // Closed once, however it goes: the back arrow, or the round ending under it, which takes the
  // chat and this page away with no tap, and would leave the time on it unknown.
  const onClose = useRef(props.onClose);
  onClose.current = props.onClose;
  const closed = useRef(false);
  const close = () => {
    if (closed.current) return;
    closed.current = true;
    onClose.current(furthest.current);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only on leaving; close reads refs.
  useEffect(() => () => close(), []);
  return (
    <Modal visible onRequestClose={close} animationType="slide">
      <View style={styles.page} testID="article-page">
        <View style={styles.bar}>
          <Pressable
            testID="article-back"
            accessibilityRole="button"
            accessibilityLabel={texts.closeArticle}
            onPress={close}
            style={styles.back}
          >
            <BackIcon colour={theme.ink} />
          </Pressable>
          <Text style={styles.outlet} numberOfLines={1}>
            {article.outlet}
          </Text>
        </View>
        <ScrollView
          scrollEventThrottle={100}
          onLayout={(event) => {
            sizes.current.screen = event.nativeEvent.layout.height;
            see(sizes.current.screen);
          }}
          onContentSizeChange={(_, height) => {
            sizes.current.page = height;
            see(sizes.current.screen);
          }}
          onScroll={(event) => {
            const { contentOffset, layoutMeasurement } = event.nativeEvent;
            see(contentOffset.y + layoutMeasurement.height);
          }}
        >
          <View style={styles.body}>
            <Text style={styles.headline} accessibilityRole="header">
              {article.headline}
            </Text>
            <Text style={styles.by}>
              {article.date !== "" ? `${article.outlet} · ${article.date}` : article.outlet}
            </Text>
            {article.imageUrl && (
              <Image source={{ uri: serverUrl() + article.imageUrl }} style={styles.hero} />
            )}
            <Blocks blocks={article.body} accent={props.accent} />
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: theme.head },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingRight: 16,
    minHeight: 52,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: theme.line,
  },
  back: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  outlet: { flex: 1, fontSize: 15, fontWeight: "600", color: theme.ink },
  body: { width: "100%", maxWidth: 640, alignSelf: "center", padding: 16, gap: 8 },
  headline: { fontSize: 22, lineHeight: 28, fontWeight: "700", color: theme.ink },
  by: { fontSize: 13, color: theme.muted },
  hero: { width: "100%", aspectRatio: 16 / 9, borderRadius: 6 },
});
