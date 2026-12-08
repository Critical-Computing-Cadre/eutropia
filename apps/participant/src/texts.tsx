import { interfaceTexts, type Texts } from "@eutropia/core";
import { createContext, type ReactNode, useContext } from "react";

/**
 * The app's own words (ADR 32). The server sends them in `ready`, in the seat's language, and the
 * app's root hands them down here. Until then, and outside a session, they're the English defaults.
 */
const TextsContext = createContext<Texts>(interfaceTexts);

export function TextsProvider(props: { texts: Texts; children: ReactNode }) {
  return <TextsContext.Provider value={props.texts}>{props.children}</TextsContext.Provider>;
}

/** The app's words, for a component to show. A component never types a word of its own. */
export function useTexts(): Texts {
  return useContext(TextsContext);
}
