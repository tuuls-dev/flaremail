import { OAuthError, OAuthProvider } from "@cloudflare/workers-oauth-provider";
import { findAgentUser } from "../../modules/agents/index";
import { connectDatabase } from "../../platform/database/client";
import { agentScope, getAgentOrigin, type AgentEnvironment } from "./configuration";
import { fetchAgentConsent } from "./consent";
import { agentTokenProps, fetchAgentTools } from "./tools";

export function createAgentProvider(origin: string) {
	return new OAuthProvider<AgentEnvironment>({
		apiRoute: `${origin}/mcp`,
		apiHandler: { fetch: fetchAgentTools },
		defaultHandler: { fetch: fetchAgentConsent },
		authorizeEndpoint: `${origin}/oauth/authorize`,
		tokenEndpoint: `${origin}/oauth/token`,
		clientRegistrationEndpoint: `${origin}/oauth/register`,
		clientIdMetadataDocumentEnabled: true,
		scopesSupported: [agentScope],
		requiredScopes: [agentScope],
		resourceMetadata: {
			resource: `${origin}/mcp`,
			authorization_servers: [origin],
			resource_name: "Flaremail",
		},
		async tokenExchangeCallback({ env, props, userId, clientId }) {
			const connection = agentTokenProps.safeParse(props);

			if (!connection.success) {
				throw new OAuthError("invalid_grant", {
					description: "The Flaremail connection is not available.",
				});
			}

			const database = connectDatabase(env);

			try {
				const identity = Object.assign({}, connection.data, { userId, clientId });

				if (!(await findAgentUser(database, identity))) {
					throw new OAuthError("invalid_grant", {
						description: "The Flaremail connection is not available.",
					});
				}
			} finally {
				database.close();
			}
		},
	});
}

export async function fetchAgentConnection(
	request: Request,
	environment: AgentEnvironment,
	context: ExecutionContext,
) {
	const origin = getAgentOrigin(environment);

	if (!origin || origin !== new URL(request.url).origin) {
		return new Response(null, { status: 404 });
	}

	const provider = createAgentProvider(origin);
	return provider.fetch(request, environment, context);
}
