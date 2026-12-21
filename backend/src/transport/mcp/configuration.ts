import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export type AgentEnvironment = Cloudflare.Env & {
	MCP_ORIGIN?: string;
	OAUTH_KV?: KVNamespace;
	OAUTH_PROVIDER?: OAuthHelpers;
};

export const agentScope = "flaremail:connect";

export function getAgentOrigin(environment: AgentEnvironment) {
	if (!environment.MCP_ORIGIN || !environment.OAUTH_KV) {
		return null;
	}

	const url = URL.parse(environment.MCP_ORIGIN);

	if (!url || environment.MCP_ORIGIN.replace(/\/$/, "") !== url.origin) {
		return null;
	}

	const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
	return url.protocol === "https:" || (url.protocol === "http:" && loopback) ? url.origin : null;
}

export function isAgentRoute(path: string) {
	return path.startsWith("/oauth/") || agentRoutes.has(path);
}

const agentRoutes = new Set([
	"/mcp",
	"/.well-known/oauth-authorization-server",
	"/.well-known/oauth-protected-resource",
	"/.well-known/oauth-protected-resource/mcp",
]);
