import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Served at /monitor/, beside the participant app at /. The API's /admin/ routes are on the same
// address, so the sign-in cookie works: CloudFront does that on staging, and this proxy here.
export default defineConfig({
  base: "/monitor/",
  plugins: [react()],
  server: {
    port: 5180,
    proxy: { "/admin": process.env.API_URL ?? "http://localhost:3000" },
  },
});
