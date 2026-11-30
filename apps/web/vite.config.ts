import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    // In development, the browser calls /api/... on the Vite server (port 5173)
    // and Vite forwards it to the API (port 4000). Same origin = no CORS hassle.
    proxy: {
      "/api": "http://localhost:4000",
    },
  },
});
