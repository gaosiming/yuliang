import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  build: {
    lib: {
      entry: resolve(__dirname, "src/index.ts"),
      name: "LLMDockPet",
      formats: ["es", "umd"],
      fileName: (format) => (format === "es" ? "llm-dock-pet.es.js" : "llm-dock-pet.umd.cjs"),
    },
    outDir: "dist",
    emptyOutDir: false,
    sourcemap: true,
  },
});
