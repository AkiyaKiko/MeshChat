import { fileURLToPath } from "node:url";
import { defineConfig, normalizePath, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { VitePWA } from "vite-plugin-pwa";

function exposeRnnoiseProcessor(): Plugin {
	const entry = normalizePath(fileURLToPath(import.meta.resolve("@audio/neural-denoise/worklet")));
	return {
		name: "meshchat-rnnoise-processor",
		enforce: "pre",
		transform(source, id) {
			if (normalizePath(id.split("?")[0]) !== entry) return;
			const registration = "registerProcessor('neural-denoise', NeuralDenoise)";
			if (!source.includes(registration)) this.error("Review the pinned RNNoise worklet entry before upgrading it.");
			// Reuse the upstream processor and framing in our worklet with a lifecycle port.
			return source.replace(registration, "export { NeuralDenoise }");
		},
	};
}

export default defineConfig({
	plugins: [exposeRnnoiseProcessor(), react(), cloudflare(), VitePWA({
		outDir: "dist/client",
		manifest: false,
		injectRegister: null,
		registerType: "prompt",
		workbox: {
			clientsClaim: true,
			cleanupOutdatedCaches: true,
			globPatterns: ["**/*.{html,js,css,png,svg,webmanifest,woff2}"],
			navigateFallback: "/index.html",
			navigateFallbackDenylist: [/^\/(?:api|ws)(?:\/|$)/],
			runtimeCaching: [{
				urlPattern: ({ url, sameOrigin }) => sameOrigin && /^\/assets\/rnnoise-[\w-]+\.bin$/.test(url.pathname),
				handler: "CacheFirst",
				options: { cacheName: "meshchat-rnnoise", expiration: { maxEntries: 2, maxAgeSeconds: 30 * 24 * 60 * 60 } },
			}],
		},
	})],
	optimizeDeps: { exclude: ["@audio/neural-denoise/worklet"] },
	worker: { format: "es", plugins: () => [exposeRnnoiseProcessor()] },
	server: {
		port: 5173,
		strictPort: true,
		fs: { deny: [".env", ".env.*", ".dev.vars*", "*.{crt,pem}", "**/.git/**", "**/.wrangler/**"] },
	},
});
