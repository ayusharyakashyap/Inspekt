import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const API = `http://localhost:${process.env.PORT || 8080}`;

export default defineConfig({
  root: "web",
  plugins: [react(), tailwindcss()],
  build: { outDir: "../dist/web", emptyOutDir: true },
  server: {
    port: 5173,
    host: true,
    proxy: {
      "/api": API,
      "/media": API,
      "/ws": { target: API.replace("http", "ws"), ws: true },
    },
  },
});
