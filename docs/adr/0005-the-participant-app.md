# 5. One Expo codebase for the participant app

**Status:** Accepted

## Context

Participants use the platform on phones and in desktop browsers. The design asks for apps that feel like the messengers people already use, with a task panel beside or behind the chat.

`spikes/chat-and-draw` tested one Expo app for both: a chat with held delivery, and a map to draw on. It was tried in desktop Chrome and on a Samsung Android phone in Expo Go. Chat, drawing, undo and clear, locking the phone, and reconnecting all worked. Drawing kept up with a finger. The only code that differs between phone and web is the drawing component, in two files of about 130 lines each.

One thing went wrong on the phone: the keyboard covered the message box. Android now draws apps edge to edge, so the keyboard slides over the app, and React Native's `KeyboardAvoidingView` came up short. The fix was small and in shared code. The results are in the Phase 0 build 1 write-up.

Not tried: an iPhone, a phone's browser, Safari, and Firefox.

## Decision

- The participant app is one Expo codebase, for iOS, Android, and the web.
- Where a component can't be shared, it gets a `.web.tsx` and a `.native.tsx` file behind one interface. Everything else is shared.
- The app is its own project outside the pnpm workspace, as the throwaway was, so React Native's dependencies stay out of the server.
- Keyboard handling is a first-class part of the chat screen, and is tested on a real Android phone and a real iPhone before a study uses it.
- The first real version is tried on an iPhone, a phone's browser, Safari, and Firefox before anything else is built on it.

## Alternatives

- **A React web app first, a native app later.** Faster to a first study, but two apps to keep in step, and the phone is where a messenger has to feel right.
- **A React web app inside a thin native shell.** This is what Truman 3's phone app is. Cheapest, but a messenger in a web view tends to feel wrong around the keyboard and scrolling, which is the part that already needed care here.

## When to look again

- The iPhone or browser checks turn up something that can't be fixed in a shared component.
- The files that differ by platform grow well past the drawing component.
