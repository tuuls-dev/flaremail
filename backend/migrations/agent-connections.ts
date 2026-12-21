import { createIndex, createTable, type Migration } from "migratrom";
import { migrationDialect } from "./baseline";

const schema = "main";

export const agentConnectionsMigration: Migration = {
	id: 2,
	parentId: 1,
	operations: [
		createTable(
			schema,
			"agent_connections",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "user_id", typeSql: "TEXT REFERENCES users(id) ON DELETE CASCADE" },
				{ name: "client_id", typeSql: "TEXT" },
				{ name: "client_name", typeSql: "TEXT" },
				{ name: "client_host", typeSql: "TEXT" },
				{ name: "created_at", typeSql: "INTEGER" },
				{ name: "revoked_at", typeSql: "INTEGER", nullable: true },
				{ name: "request_window", typeSql: "INTEGER", defaultSql: "DEFAULT 0" },
				{ name: "request_count", typeSql: "INTEGER", defaultSql: "DEFAULT 0" },
			],
			migrationDialect,
		),
		createIndex(
			schema,
			"agent_connections",
			"agent_connections_owner",
			["user_id"],
			migrationDialect,
		),
		createTable(
			schema,
			"agent_mailbox_grants",
			[
				{
					name: "connection_id",
					typeSql: "TEXT REFERENCES agent_connections(id) ON DELETE CASCADE",
				},
				{ name: "mailbox_id", typeSql: "TEXT REFERENCES mailboxes(id) ON DELETE CASCADE" },
				{ name: "can_read", typeSql: "INTEGER CHECK (can_read IN (0,1))" },
				{ name: "can_draft", typeSql: "INTEGER CHECK (can_draft IN (0,1))" },
			],
			migrationDialect,
			{ columns: ["connection_id", "mailbox_id"] },
		),
		createTable(
			schema,
			"agent_drafts",
			[
				{ name: "draft_id", typeSql: "TEXT PRIMARY KEY REFERENCES drafts(id) ON DELETE CASCADE" },
				{
					name: "connection_id",
					typeSql: "TEXT REFERENCES agent_connections(id) ON DELETE CASCADE",
				},
			],
			migrationDialect,
		),
	],
};
