import { Pressable, ScrollView, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { useTexts } from "./texts";
import { theme } from "./theme";

/**
 * Replies the person could send next, above the message box. Pressing one puts it in the box,
 * where it can be changed before it's sent. On a narrow screen they're one row that scrolls
 * sideways; on a wide one they wrap.
 */
export function Suggestions(props: {
  items: string[];
  /** The one in the box now, if one was pressed. */
  picked: number | null;
  accent: string;
  onPick(index: number): void;
}) {
  const texts = useTexts();
  const { width } = useWindowDimensions();
  const wide = width >= theme.narrow;
  const buttons = props.items.map((item, index) => {
    const picked = props.picked === index;
    return (
      <Pressable
        // biome-ignore lint/suspicious/noArrayIndexKey: a set never changes order, and its position is what's recorded.
        key={index}
        testID={`suggestion-${index}`}
        accessibilityRole="button"
        accessibilityState={{ selected: picked }}
        onPress={() => props.onPick(index)}
        style={({ pressed }) => [
          styles.chip,
          picked && { backgroundColor: props.accent, borderColor: props.accent },
          pressed && styles.pressed,
        ]}
      >
        <Text style={[styles.chipText, picked && styles.chipTextPicked]} numberOfLines={2}>
          {item}
        </Text>
      </Pressable>
    );
  });
  return (
    <View style={styles.box} testID="suggestions">
      <Text style={styles.label}>{texts.suggestedReplies}</Text>
      {wide ? (
        <View style={styles.wrap}>{buttons}</View>
      ) : (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.row}
        >
          {buttons}
        </ScrollView>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { paddingTop: 10, paddingHorizontal: 20, gap: 8 },
  label: { fontSize: 13, color: theme.muted },
  wrap: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  row: { gap: 8, paddingRight: 20 },
  chip: {
    minHeight: 44,
    maxWidth: 320,
    paddingHorizontal: 16,
    justifyContent: "center",
    borderRadius: 18,
    borderWidth: 1,
    borderColor: theme.field,
    backgroundColor: theme.surface,
  },
  chipText: { fontSize: 15, color: theme.ink },
  chipTextPicked: { color: theme.onAccent },
  pressed: { opacity: 0.7 },
});
