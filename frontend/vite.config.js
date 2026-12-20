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
    // Monaco and xterm are large; split them out so the dashboard loads fast.
    chunkSizeWarningLimit: 1500,
  },
});
