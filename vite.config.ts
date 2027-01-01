import { fileURLToPath } from "node:url";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { defineConfig, normalizePath, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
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

function compressedCaptionAssets(): Plugin {
	return {
		name: "meshchat-caption-model-bytes",
		configureServer(server) {
			server.middlewares.use((request, response, next) => {
				if (request.method !== "GET") return next();
				const file = /^\/tinyasr\/(zh\.tzf\.gz|en-ru-uk\.tzf\.gz|ja\.tzf\.gz|tinylid\.bin\.gz)\.bin(?:\?.*)?$/.exec(request.url ?? "")?.[1];
				if (!file) return next();
				// Vite normally sets Content-Encoding for .gz, which would inflate the cached download.
				const source = new URL("./public/tinyasr/" + file, import.meta.url);
				void stat(source).then(info => {
					const stream = createReadStream(source);
					stream.on("error", error => response.destroy(error));
					response.on("close", () => stream.destroy());
					response.setHeader("Content-Type", "application/octet-stream");
					response.setHeader("Content-Length", info.size);
					stream.pipe(response);
				}).catch(() => { response.statusCode = 404; response.end(); });
			});
		},
	};
}

export default defineConfig({
	plugins: [compressedCaptionAssets(), rnnoiseWorklet(), zodAnnotationComments(), react(), cloudflare(), VitePWA({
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
		// Cross-origin isolation unlocks the threaded TinyASR build (SharedArrayBuffer helpers).
		headers: {
			"Cross-Origin-Opener-Policy": "same-origin",
			"Cross-Origin-Embedder-Policy": "require-corp",
		},
		fs: { deny: [".env", ".env.*", ".dev.vars*", "*.{crt,pem}", "**/.git/**", "**/.wrangler/**"] },
	},
});
