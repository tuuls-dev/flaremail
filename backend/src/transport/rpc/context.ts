import type { User } from "@flaremail/contracts";
import type { Database } from "../../platform/database/client";
import type { Sender } from "../../platform/email/sender";
import type { AgentEnvironment } from "../mcp/configuration";
export type AppEnvironment = AgentEnvironment;
export interface RequestContext {
	database: Database;
	requestId: string;
	sender: Sender;
	user: User | null;
	agentEndpoint: string | null;
	sessionToken: string | undefined;
	clientIp: string;
	setSessionToken: (token: string) => void;
	clearSessionToken: () => void;
}
