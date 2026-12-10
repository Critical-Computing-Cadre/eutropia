import { useEffect, useState } from "react";
import { Platform } from "react-native";

/**
 * The part of the page a phone shows, which shrinks when its keyboard opens. Chrome on Android
 * and Safari on an iPhone both leave the page its full height and pan over it, so a chat drawn to
 * the page's height would have its message box under the keyboard. Drawn to this, it stays
 * above it, with the header still at the top. Null where the browser doesn't say.
 */
export function useVisibleArea(): { top: number; height: number } | null {
  const viewport =
    Platform.OS === "web" && typeof window !== "undefined" ? window.visualViewport : null;
  const read = () => (viewport ? { top: viewport.offsetTop, height: viewport.height } : null);
  const [area, setArea] = useState(read);
  useEffect(() => {
    if (!viewport) return;
    const update = () => setArea({ top: viewport.offsetTop, height: viewport.height });
    viewport.addEventListener("resize", update);
    viewport.addEventListener("scroll", update);
    return () => {
      viewport.removeEventListener("resize", update);
      viewport.removeEventListener("scroll", update);
    };
  }, [viewport]);
  return area;
}
