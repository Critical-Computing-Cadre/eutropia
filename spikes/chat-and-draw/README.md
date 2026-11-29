# Throwaway build 1: chat and a drawing panel

**Throwaway** (ADR 4). It answers one question from Phase 0: does one Expo codebase hold up for a chat with a task panel, on a phone and in a desktop browser?

It is its own Expo project, with npm, outside the pnpm workspace. Made with Expo 58.1 and React Native 0.88.

## What's in it

- A chat that talks to throwaway build 2's server (`spikes/held-delivery`).
- A map panel you can draw on, with Undo and Clear.
- A lag meter in the corner of the map: how long it takes from a finger or mouse moving to its point being drawn.
- At 900 points wide or more, the map and chat sit side by side. Narrower, they are two tabs.

The pass rule: it runs on every device, the line doesn't lag, and the only code that differs between phone and web is in `src/DrawingPanel.web.tsx` and `src/DrawingPanel.native.tsx`.

## Run it

Start build 2's server first, from the repository's top folder:

```
docker compose up --detach --wait
PORT=3100 RULE=blame pnpm --filter @moshi/spike-held-delivery start
PORT=3101 RULE=blame pnpm --filter @moshi/spike-held-delivery start   # optional second copy, in another terminal
```

Then, in this folder:

```
npm install
npx expo start
```

- **In a browser:** press `w`, or open the address it prints. Open a second window for the other seat.
- **On a phone:** install Expo Go and scan the code. The phone and the laptop have to be on the same Wi-Fi.

On the start screen, set:

- **Server:** `ws://localhost:3100` in a browser on the laptop. On a phone, the laptop's address on the Wi-Fi, such as `ws://192.168.1.40:3100` (find it with `ipconfig getifaddr en0`). To save typing, start Expo with `EXPO_PUBLIC_SERVER_URL=ws://192.168.1.40:3100 npx expo start`.
- **World:** the same word on both devices.
- **Seat:** `a` on one, `b` on the other.

With `RULE=blame`, a message arrives 3 to 6 seconds after it's sent.

## Test

```
node --test src/strokes.test.ts
npx tsc --noEmit
```

The device checklist and results are in the vault note `Phase 0 build 1 write-up`.
