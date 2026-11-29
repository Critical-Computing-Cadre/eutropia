import type { PageBlock, Span } from "@eutropia/core";
import { Linking, StyleSheet, Text, View } from "react-native";
import { theme } from "./theme";

function Spans(props: { spans: Span[]; accent: string }) {
  return props.spans.map((span, index) => {
    const href = span.href;
    return (
      <Text
        // biome-ignore lint/suspicious/noArrayIndexKey: a page's text never changes order.
        key={index}
        style={[
          span.bold && styles.bold,
          span.italic && styles.italic,
          href !== undefined && { color: props.accent, textDecorationLine: "underline" },
        ]}
        {...(href === undefined
          ? {}
          : { accessibilityRole: "link" as const, onPress: () => void Linking.openURL(href) })}
      >
        {span.text}
      </Text>
    );
  });
}

/** Draws a page's text. Only text is ever drawn: there's no HTML anywhere in a page. */
export function Blocks(props: { blocks: PageBlock[]; accent: string }) {
  return (
    <View style={styles.blocks}>
      {props.blocks.map((block, index) => {
        const key = index;
        if (block.kind === "heading") {
          return (
            <Text
              key={key}
              accessibilityRole="header"
              style={[
                styles.heading,
                block.level === 1 && styles.h1,
                block.level === 3 && styles.h3,
              ]}
            >
              <Spans spans={block.spans} accent={props.accent} />
            </Text>
          );
        }
        if (block.kind === "paragraph") {
          return (
            <Text key={key} style={styles.text}>
              <Spans spans={block.spans} accent={props.accent} />
            </Text>
          );
        }
        return (
          <View key={key} style={styles.list}>
            {block.items.map((item, at) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: a list's items never change order.
              <View key={at} style={styles.item}>
                <Text style={[styles.text, styles.mark]}>{block.ordered ? `${at + 1}.` : "•"}</Text>
                <Text style={[styles.text, styles.itemText]}>
                  <Spans spans={item} accent={props.accent} />
                </Text>
              </View>
            ))}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  blocks: { gap: 14 },
  heading: { fontSize: 21, fontWeight: "600", color: theme.ink, lineHeight: 28 },
  h1: { fontSize: 26, lineHeight: 33 },
  h3: { fontSize: 18, lineHeight: 25 },
  text: { fontSize: 16, lineHeight: 25, color: theme.ink },
  bold: { fontWeight: "600" },
  italic: { fontStyle: "italic" },
  list: { gap: 8 },
  item: { flexDirection: "row", gap: 10 },
  mark: { minWidth: 18, color: theme.muted },
  itemText: { flex: 1 },
});
