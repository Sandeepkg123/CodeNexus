import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    // The IDE chunk (Monaco wrapper, xterm, socket.io) is large but loaded on demand.
    chunkSizeWarningLimit: 1500,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            // The libraries the first screen needs (React, the router, Redux, axios,
            // toasts) change far less often than the app code, so they get their own
            // chunk that stays cached across deploys. `$initial` limits the group to
            // modules the entry loads anyway, so lazy-only libraries (Firebase,
            // xterm, socket.io, date-fns) stay in the chunks that use them.
            { name: "vendor", test: /[\\/]node_modules[\\/]/, tags: ["$initial"] },
          ],
        },
      },
    },
  },
});
