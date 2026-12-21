import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export const API_PORT = Number(process.env.API_PORT ?? 5174);

export default defineConfig({
  plugins: [react()],
  build: { chunkSizeWarningLimit: 1500 },
  server: {
    host: "127.0.0.1",
    port: 5173,
    proxy: { "/api": `http://127.0.0.1:${API_PORT}` },
  },
});
