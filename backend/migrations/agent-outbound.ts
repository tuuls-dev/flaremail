import { addColumn, type Migration } from "migratrom";
import { migrationDialect } from "./baseline";

export const agentOutboundMigration: Migration = {
	id: 3,
	parentId: 2,
	operations: [
		...["can_send", "can_reply", "can_reply_all"].map((name) =>
			addColumn(
				"main",
				"agent_mailbox_grants",
				{ name, typeSql: `INTEGER CHECK (${name} IN (0,1))`, defaultSql: "DEFAULT 0" },
				migrationDialect,
			),
		),
		addColumn(
			"main",
			"send_attempts",
			{ name: "agent_request_fingerprint", typeSql: "TEXT", nullable: true },
			migrationDialect,
		),
	],
};
