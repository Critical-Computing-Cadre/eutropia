/**
 * Where the API is. Set EXPO_PUBLIC_SERVER_URL when it isn't on this machine.
 * The browser tests point each window at a different copy of the server through a global.
 */
export function serverUrl(): string {
  const injected = (globalThis as { EUTROPIA_SERVER_URL?: string }).EUTROPIA_SERVER_URL;
  return injected ?? process.env.EXPO_PUBLIC_SERVER_URL ?? "http://localhost:3000";
}
