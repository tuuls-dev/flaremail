import { bindings, defineConfig } from "cf/config";

export default defineConfig({
	worker: {
		name: "flaremail",
		entrypoint: "../backend/src/index.ts",
		compatibilityDate: "2026-10-19",
		compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
		assets: {
			notFoundHandling: "single-page-application",
			runWorkerFirst: ["/api/*", "/mcp", "/oauth/*", "/.well-known/oauth-*"],
		},
		env: {
			EMAIL: bindings.sendEmail(),
			APP_ORIGIN: bindings.text<string>(""),
			SEND_MODE: bindings.text<string>("simulate"),
			TURSO_DATABASE_URL: bindings.secret(),
			TURSO_AUTH_TOKEN: bindings.secret(),
		},
		observability: { enabled: true, traces: { enabled: true } },
	},
});
