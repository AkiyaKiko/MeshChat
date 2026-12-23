import { fileURLToPath } from "node:url";
import { defineConfig, normalizePath, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { cloudflare } from "@cloudflare/vite-plugin";
import { VitePWA } from "vite-plugin-pwa";

function rnnoiseWorklet(): Plugin {
	const worklet = import.meta.resolve("@audio/neural-denoise/worklet");
	const entry = normalizePath(fileURLToPath(worklet));
	const runtime = normalizePath(fileURLToPath(new URL("rnnoise.js", worklet)));
	return {
		name: "meshchat-rnnoise-worklet",
		enforce: "pre",
		transform(source, id) {
			const module = normalizePath(id.split("?")[0]);
			if (module === runtime) {
				// MeshChat passes the fetched weights to the worklet through processorOptions.
				const nodeLoader = "if (url.protocol === 'file:') return new Uint8Array((await import('node:fs')).readFileSync(url))";
				if (!source.includes(nodeLoader)) this.error("Review the pinned RNNoise model loader before upgrading it.");
				return source.replace(nodeLoader, "");
			}
			if (module !== entry) return;
			const registration = "registerProcessor('neural-denoise', NeuralDenoise)";
			if (!source.includes(registration)) this.error("Review the pinned RNNoise worklet entry before upgrading it.");
			// Reuse the upstream processor and framing in our worklet with a lifecycle port.
			return source.replace(registration, "export { NeuralDenoise }");
		},
	};
}

function zodAnnotationComments(): Plugin {
	const core = import.meta.resolve("zod/v4/core");
	const files = ["regexes.js", "util.js"].map(file => normalizePath(fileURLToPath(new URL(file, core))));
	return {
		name: "meshchat-zod-annotation-comments",
		apply: "build",
		enforce: "pre",
		transform(source, id) {
			if (!files.includes(normalizePath(id))) return;
			// Rollup treats the quoted marker in this prose as an annotation (Zod issue #6619).
			return source.replace("`@__PURE__`", "pure annotation");
		},
	};
}

export default defineConfig({
	resolve: { alias: { "@": fileURLToPath(new URL("./src/client", import.meta.url)) } },
	plugins: [rnnoiseWorklet(), zodAnnotationComments(), tailwindcss(), react(), cloudflare(), VitePWA({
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
	worker: { format: "es", plugins: () => [rnnoiseWorklet()] },
	server: {
		port: 5173,
		strictPort: true,
		fs: { deny: [".env", ".env.*", ".dev.vars*", "*.{crt,pem}", "**/.git/**", "**/.wrangler/**"] },
	},
});
