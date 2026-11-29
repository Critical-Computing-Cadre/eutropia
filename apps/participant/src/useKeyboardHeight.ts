import { useEffect, useState } from "react";
import { Keyboard, Platform } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

/**
 * How much of the screen the keyboard covers, in points. Always 0 in a browser.
 *
 * The app draws edge to edge, so the keyboard slides over it, and React Native's own
 * KeyboardAvoidingView came up short on a Samsung phone. This asks the phone instead.
 */
export function useKeyboardHeight(): number {
  const [height, setHeight] = useState(0);
  // The screen already keeps clear of the bar at the bottom. An iPhone's keyboard height includes
  // that bar, so it comes off. Android reports the height above its bar already.
  const insets = useSafeAreaInsets();
  const bottom = Platform.OS === "ios" ? insets.bottom : 0;

  useEffect(() => {
    const showing = Platform.OS === "ios" ? "keyboardWillShow" : "keyboardDidShow";
    const hiding = Platform.OS === "ios" ? "keyboardWillHide" : "keyboardDidHide";
    const shown = Keyboard.addListener(showing, (event) => setHeight(event.endCoordinates.height));
    const hidden = Keyboard.addListener(hiding, () => setHeight(0));
    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  return Math.max(0, height - bottom);
}
