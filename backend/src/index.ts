import { createApp } from "./app";
import { connectDatabase } from "./platform/database/client";
import { receiveInboundEmail } from "./transport/inbound/handler";
import { isAgentRoute, type AgentEnvironment } from "./transport/mcp/configuration";
import { fetchAgentConnection } from "./transport/mcp/provider";
const app = createApp();
export default {
	fetch(request, environment, context) {
		if (isAgentRoute(new URL(request.url).pathname)) {
			return fetchAgentConnection(request, environment, context);
		}

		return app.fetch(request, environment, context);
	},
	async email(message, environment) {
		const database = connectDatabase(environment);

		try {
			await receiveInboundEmail(message, database);
		} finally {
			database.close();
		}
	},
} satisfies ExportedHandler<AgentEnvironment>;
