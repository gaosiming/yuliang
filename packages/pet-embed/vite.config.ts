import { defineConfig } from "vite";
import { resolve } from "path";

export default defineConfig({
  build: {
    lib: {
      entry: resolve(__dirname, "src/index.ts"),
      name: "YuLiangPet",
      formats: ["es", "umd"],
      fileName: (format) => (format === "es" ? "yuliang-pet.es.js" : "yuliang-pet.umd.cjs"),
    },
    outDir: "dist",
    emptyOutDir: false,
    sourcemap: true,
  },
});
