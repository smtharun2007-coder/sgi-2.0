import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks: {
          react_vendor: ["react", "react-dom", "react-router-dom"],
          recharts_vendor: ["recharts"],
          editor_vendor: [
            "@tiptap/react",
            "@tiptap/starter-kit",
            "@tiptap/extension-text-style",
            "@tiptap/extension-text-align",
            "dompurify",
          ],
          supabase_vendor: ["@supabase/supabase-js"],
        },
      },
    },
  },
});
