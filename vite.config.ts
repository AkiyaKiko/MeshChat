import { randomBytes } from "node:crypto";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig(({ command, isPreview }) => {
	const localDev = command === "serve" && !isPreview;
	const devSecret = localDev ? (process.env.SESSION_SECRET ??= randomBytes(32).toString("hex")) : undefined;
	return {
		plugins: [react(), tailwindcss(), cloudflare({
			config: devSecret ? config => ({
				vars: { ...config.vars, SESSION_SECRET: devSecret },
			}) : undefined,
		})],
		server: {
			port: 5173,
			strictPort: localDev,
			fs: { deny: [".env", ".env.*", ".dev.vars*", "*.{crt,pem}", "**/.git/**", "**/.wrangler/**"] },
		},
	};
});
