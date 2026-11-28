import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
	plugins: [react(), tailwindcss(), cloudflare()],
	server: {
		port: 5173,
		strictPort: true,
		fs: { deny: [".env", ".env.*", ".dev.vars*", "*.{crt,pem}", "**/.git/**", "**/.wrangler/**"] },
	},
});
