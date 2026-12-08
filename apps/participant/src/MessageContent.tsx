import type { ShownContent } from "@eutropia/core";
import { useState } from "react";
import { Image, Modal, Pressable, StyleSheet, Text, View } from "react-native";
import { serverUrl } from "./config";
import { useTexts } from "./texts";
import { theme } from "./theme";

/**
 * What a message holds beyond its words (ADR 33): its marks, an image that opens full size, or a
 * link card. Drawn plainly here; the Messenger template changes how it looks, not what it is.
 */
export function MessageContent(props: {
  content: ShownContent | null;
  /** Called when the image is opened full size, and when it's closed. */
  onImage(open: boolean): void;
}) {
  const texts = useTexts();
  const [open, setOpen] = useState(false);
  const { content } = props;
  if (!content) return null;
  const { image, card, marks } = content;

  function show(next: boolean) {
    setOpen(next);
    props.onImage(next);
  }

  return (
    <View>
      {marks.length > 0 && (
        <Text style={styles.mark} testID="message-forwarded">
          ↪ {marks.includes("forwarded-many") ? texts.forwardedMany : texts.forwarded}
        </Text>
      )}
      {image && (
        <>
          <Pressable
            onPress={() => show(true)}
            accessibilityRole="imagebutton"
            accessibilityLabel={texts.openImage}
            testID="message-image"
          >
            <Image source={{ uri: serverUrl() + image.url }} style={styles.image} />
          </Pressable>
          <Modal visible={open} transparent onRequestClose={() => show(false)}>
            <View style={styles.full}>
              <Image
                source={{ uri: serverUrl() + image.url }}
                style={styles.fullImage}
                resizeMode="contain"
              />
              <Pressable onPress={() => show(false)} style={styles.close} testID="image-close">
                <Text style={styles.closeText}>{texts.close}</Text>
              </Pressable>
            </View>
          </Modal>
        </>
      )}
      {card && (
        <View style={styles.card} testID="message-card">
          {card.imageUrl && (
            <Image source={{ uri: serverUrl() + card.imageUrl }} style={styles.cardImage} />
          )}
          <View style={styles.cardText}>
            <Text style={styles.cardTitle}>{card.title}</Text>
            {card.line !== "" && <Text style={styles.cardLine}>{card.line}</Text>}
            <Text style={styles.cardSite}>{card.site}</Text>
          </View>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  mark: { fontSize: 12, fontStyle: "italic", color: theme.muted, marginBottom: 4 },
  image: { width: 220, height: 220, borderRadius: 10, backgroundColor: theme.line },
  full: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.92)",
    alignItems: "center",
    justifyContent: "center",
    padding: 16,
  },
  fullImage: { width: "100%", height: "80%" },
  close: { marginTop: 16, paddingVertical: 10, paddingHorizontal: 20 },
  closeText: { color: "#fff", fontSize: 16 },
  card: { width: 240, borderRadius: 10, overflow: "hidden", backgroundColor: "rgba(0,0,0,0.05)" },
  cardImage: { width: 240, height: 120 },
  cardText: { padding: 8, gap: 2 },
  cardTitle: { fontWeight: "600", fontSize: 14 },
  cardLine: { fontSize: 13, color: theme.muted },
  cardSite: { fontSize: 12, color: theme.muted },
});
