import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import f10 from "../../packages/build/src/vite";

export default defineConfig({
  plugins: [f10()],
  resolve: {
    alias: {
      "@f10/runtime": fileURLToPath(new URL("../../packages/runtime/src/index.ts", import.meta.url)),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    fs: { allow: ["../.."] },
  },
});
