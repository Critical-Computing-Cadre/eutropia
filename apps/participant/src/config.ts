/**
 * Where the API is. Set EXPO_PUBLIC_SERVER_URL when it isn't on this machine, or to `same-origin`
 * when the API answers at the address the page came from, as it does behind CloudFront.
 * The browser tests point each window at a different copy of the server through a global.
 */
export function serverUrl(): string {
  const injected = (globalThis as { EUTROPIA_SERVER_URL?: string }).EUTROPIA_SERVER_URL;
  if (injected) return injected;
  const given = process.env.EXPO_PUBLIC_SERVER_URL;
  if (given === "same-origin") {
    const here = (globalThis as { location?: { origin: string } }).location;
    if (here) return here.origin;
  }
  return given ?? "http://localhost:3000";
}
