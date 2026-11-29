# 7. The participant app joins the workspace

**Status:** Accepted. Changes one point of record 5.

## Context

Record 5 kept the Expo app outside the pnpm workspace, as the throwaway build was, so React Native's dependencies stayed away from the server.

The design has the participant app and the admin app sharing screen components (`packages/ui`, `packages/features`), so a researcher can see any seat's view. The app also needs the server's message types from `packages/core`. Copying files across would mean two versions that drift.

Expo supports pnpm workspaces. We tried it before building anything else: `apps/participant` imports from `@eutropia/core`, builds for the web, and passes the type check, with no extra bundler settings.

## Decision

- `apps/participant` is a workspace package, `@eutropia/participant`, installed by pnpm with everything else.
- It keeps its own TypeScript settings and version, from Expo. It is bundled by Metro, not run by Node.
- It may import from `packages/`. Nothing on the server imports from it.
- CI builds it for the web on every pull request.

## Alternatives

- **Outside the workspace, with generated copies of the shared types.** Works for types. Doesn't work for shared components.
- **Publishing shared packages to a registry.** A release step for code that changes daily.

## When to look again

- An Expo upgrade breaks inside the workspace and not outside it.
- A native build (not Expo Go, not the web) fails to find a workspace package. Only the web build has been tried.
