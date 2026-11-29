/** Where the API is. Set EXPO_PUBLIC_SERVER_URL when it isn't on this machine. */
export function serverUrl(): string {
  return process.env.EXPO_PUBLIC_SERVER_URL ?? "http://localhost:3000";
}
