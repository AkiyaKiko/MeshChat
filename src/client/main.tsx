import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import "./index.css";
import App from "./App.tsx";
import { enableDebug, logger } from "./state/debug";
import { readSettings } from "./state/preferences";

const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
enableDebug(readSettings().debugMode);
logger.info("app", "App initialized");

createRoot(document.getElementById("root")!).render(
	<StrictMode>
		<QueryClientProvider client={queryClient}><App /></QueryClientProvider>
	</StrictMode>,
);
