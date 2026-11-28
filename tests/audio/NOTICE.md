# RNNoise test audio

`speech.wav` is the original 48 kHz mono “reported speech” pronunciation recorded by Vealhurl for Lingua Libre. It is used under CC0 1.0. [Source and terms](https://commons.wikimedia.org/wiki/File:LL-Q1860_(eng)-Vealhurl-reported_speech.wav)

Run `pnpm test:audio` after `pnpm run build` or `pnpm check` to verify production worklet registration, silence, speech, latency, variable quanta and buffer recovery. Run `pnpm test:audio:benchmark` for deterministic fan and keyboard mixtures, RMS, peak, flagged voiced dropouts, signal-to-error ratios and processing times. The benchmark compares the bundled processor against a direct digital path and excludes the browser’s AEC, noise suppression and AGC.

Chromium and Firefox rendered the deployed worklet offline at 48 kHz. The Windows WebKit test build lacked the Web Audio interfaces, so it could not verify Safari microphone capture. Safari 16.4 introduced WebAssembly SIMD. A compatible Safari setup must also report the actual native noise suppression setting for Enhanced mode. [WebKit release notes](https://webkit.org/blog/13966/webkit-features-in-safari-16-4/)
