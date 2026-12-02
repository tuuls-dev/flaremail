import { createIndex, createTable, rawSql, SQLiteDialect, type Migration } from "migratrom";

export const migrationDialect = new SQLiteDialect();
const schema = "main";

// Migratrom's SQLite index builder only accepts plain, ascending, non-unique columns.
function createVerifiedIndex(name: string, table: string, sql: string) {
	return rawSql({
		id: `index.${table}.${name}`,
		label: `Create index ${name}`,
		execute: [{ sql }],
		postcheck: [
			{
				sql: `SELECT EXISTS (
					SELECT 1 FROM main.sqlite_schema
					WHERE type = 'index' AND name = ${migrationDialect.quoteLiteral(name)}
					AND tbl_name = ${migrationDialect.quoteLiteral(table)}
				)`,
			},
		],
	});
}

export const baselineMigration: Migration = {
	id: 1,
	parentId: null,
	operations: [
		createTable(
			schema,
			"instance",
			[
				{ name: "id", typeSql: "INTEGER PRIMARY KEY CHECK (id = 1)", nullable: true },
				{ name: "name", typeSql: "TEXT" },
				{ name: "created_at", typeSql: "INTEGER" },
			],
			migrationDialect,
		),
		createTable(
			schema,
			"users",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "email", typeSql: "TEXT UNIQUE COLLATE NOCASE" },
				{ name: "name", typeSql: "TEXT" },
				{ name: "password_hash", typeSql: "TEXT" },
				{ name: "instance_admin", typeSql: "INTEGER", defaultSql: "DEFAULT 0" },
				{ name: "must_change_password", typeSql: "INTEGER", defaultSql: "DEFAULT 1" },
				{ name: "disabled", typeSql: "INTEGER", defaultSql: "DEFAULT 0" },
				{ name: "created_at", typeSql: "INTEGER" },
			],
			migrationDialect,
		),
		createTable(
			schema,
			"sessions",
			[
				{ name: "token_hash", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "user_id", typeSql: "TEXT REFERENCES users(id) ON DELETE CASCADE" },
				{ name: "expires_at", typeSql: "INTEGER" },
			],
			migrationDialect,
		),
		createIndex(schema, "sessions", "sessions_user", ["user_id"], migrationDialect),
		createTable(
			schema,
			"login_attempts",
			[
				{ name: "key", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "count", typeSql: "INTEGER" },
				{ name: "expires_at", typeSql: "INTEGER" },
			],
			migrationDialect,
		),
		createTable(
			schema,
			"organizations",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "name", typeSql: "TEXT" },
				{ name: "created_at", typeSql: "INTEGER" },
			],
			migrationDialect,
		),
		createTable(
			schema,
			"memberships",
			[
				{ name: "org_id", typeSql: "TEXT REFERENCES organizations(id) ON DELETE CASCADE" },
				{ name: "user_id", typeSql: "TEXT REFERENCES users(id) ON DELETE CASCADE" },
				{ name: "role", typeSql: "TEXT CHECK (role IN ('admin','member'))" },
				{ name: "disabled", typeSql: "INTEGER", defaultSql: "DEFAULT 0" },
			],
			migrationDialect,
			{ columns: ["org_id", "user_id"] },
		),
		createIndex(schema, "memberships", "memberships_user", ["user_id"], migrationDialect),
		createTable(
			schema,
			"domains",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "org_id", typeSql: "TEXT REFERENCES organizations(id)" },
				{ name: "name", typeSql: "TEXT UNIQUE COLLATE NOCASE" },
				{ name: "ready", typeSql: "INTEGER", defaultSql: "DEFAULT 0" },
			],
			migrationDialect,
		),
		createTable(
			schema,
			"mailboxes",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "org_id", typeSql: "TEXT REFERENCES organizations(id)" },
				{ name: "domain_id", typeSql: "TEXT REFERENCES domains(id)" },
				{ name: "address", typeSql: "TEXT UNIQUE COLLATE NOCASE" },
				{ name: "name", typeSql: "TEXT" },
				{ name: "disabled", typeSql: "INTEGER", defaultSql: "DEFAULT 0" },
			],
			migrationDialect,
		),
		createTable(
			schema,
			"mailbox_grants",
			[
				{ name: "mailbox_id", typeSql: "TEXT REFERENCES mailboxes(id) ON DELETE CASCADE" },
				{ name: "user_id", typeSql: "TEXT REFERENCES users(id) ON DELETE CASCADE" },
			],
			migrationDialect,
			{ columns: ["mailbox_id", "user_id"] },
		),
		createIndex(schema, "mailbox_grants", "grants_user", ["user_id"], migrationDialect),
		createTable(
			schema,
			"blobs",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "mailbox_id", typeSql: "TEXT REFERENCES mailboxes(id)" },
				{ name: "owner_id", typeSql: "TEXT REFERENCES users(id)", nullable: true },
				{ name: "draft_id", typeSql: "TEXT", nullable: true },
				{ name: "filename", typeSql: "TEXT" },
				{ name: "content_type", typeSql: "TEXT" },
				{ name: "size", typeSql: "INTEGER CHECK (size >= 0)" },
				{ name: "content_id", typeSql: "TEXT", nullable: true },
				{ name: "created_at", typeSql: "INTEGER" },
			],
			migrationDialect,
		),
		createTable(
			schema,
			"blob_chunks",
			[
				{ name: "blob_id", typeSql: "TEXT REFERENCES blobs(id) ON DELETE CASCADE" },
				{ name: "chunk_index", typeSql: "INTEGER" },
				{ name: "bytes", typeSql: "BLOB" },
			],
			migrationDialect,
			{ columns: ["blob_id", "chunk_index"] },
		),
		createTable(
			schema,
			"messages",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "mailbox_id", typeSql: "TEXT REFERENCES mailboxes(id)" },
				{ name: "thread_id", typeSql: "TEXT" },
				{ name: "dedup_key", typeSql: "TEXT", nullable: true },
				{ name: "message_id", typeSql: "TEXT" },
				{ name: "in_reply_to", typeSql: "TEXT", defaultSql: "DEFAULT ''" },
				{ name: "references_json", typeSql: "TEXT", defaultSql: "DEFAULT '[]'" },
				{ name: "subject", typeSql: "TEXT" },
				{ name: "sender", typeSql: "TEXT" },
				{ name: "sender_name", typeSql: "TEXT", defaultSql: "DEFAULT ''" },
				{ name: "to_json", typeSql: "TEXT" },
				{ name: "cc_json", typeSql: "TEXT" },
				{ name: "reply_to", typeSql: "TEXT", defaultSql: "DEFAULT ''" },
				{ name: "text", typeSql: "TEXT" },
				{ name: "html", typeSql: "TEXT" },
				{ name: "snippet", typeSql: "TEXT" },
				{ name: "received_at", typeSql: "INTEGER" },
				{ name: "direction", typeSql: "TEXT CHECK (direction IN ('inbound','outbound'))" },
				{ name: "folder", typeSql: "TEXT", defaultSql: "DEFAULT 'inbox'" },
				{ name: "unread", typeSql: "INTEGER", defaultSql: "DEFAULT 1" },
				{ name: "starred", typeSql: "INTEGER", defaultSql: "DEFAULT 0" },
				{ name: "raw_blob_id", typeSql: "TEXT REFERENCES blobs(id)", nullable: true },
				{ name: "bcc_json", typeSql: "TEXT", defaultSql: "DEFAULT '[]'" },
			],
			migrationDialect,
		),
		createVerifiedIndex(
			"messages_mailbox_dedup",
			"messages",
			"CREATE UNIQUE INDEX messages_mailbox_dedup ON messages(mailbox_id,dedup_key)",
		),
		createVerifiedIndex(
			"messages_mailbox_time",
			"messages",
			"CREATE INDEX messages_mailbox_time ON messages(mailbox_id,received_at DESC)",
		),
		createIndex(
			schema,
			"messages",
			"messages_thread",
			["mailbox_id", "thread_id"],
			migrationDialect,
		),
		createIndex(
			schema,
			"messages",
			"messages_message_id",
			["mailbox_id", "message_id"],
			migrationDialect,
		),
		createTable(
			schema,
			"message_attachments",
			[
				{ name: "message_id", typeSql: "TEXT REFERENCES messages(id) ON DELETE CASCADE" },
				{ name: "blob_id", typeSql: "TEXT REFERENCES blobs(id)" },
			],
			migrationDialect,
			{ columns: ["message_id", "blob_id"] },
		),
		createTable(
			schema,
			"labels",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "mailbox_id", typeSql: "TEXT REFERENCES mailboxes(id)" },
				{ name: "name", typeSql: "TEXT" },
				{ name: "color", typeSql: "TEXT" },
			],
			migrationDialect,
		),
		createVerifiedIndex(
			"labels_mailbox_name",
			"labels",
			"CREATE UNIQUE INDEX labels_mailbox_name ON labels(mailbox_id,name)",
		),
		createTable(
			schema,
			"message_labels",
			[
				{ name: "message_id", typeSql: "TEXT REFERENCES messages(id) ON DELETE CASCADE" },
				{ name: "label_id", typeSql: "TEXT REFERENCES labels(id) ON DELETE CASCADE" },
			],
			migrationDialect,
			{ columns: ["message_id", "label_id"] },
		),
		createTable(
			schema,
			"drafts",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "mailbox_id", typeSql: "TEXT REFERENCES mailboxes(id)" },
				{ name: "author_id", typeSql: "TEXT REFERENCES users(id)" },
				{ name: "version", typeSql: "INTEGER" },
				{ name: "to_json", typeSql: "TEXT" },
				{ name: "cc_json", typeSql: "TEXT" },
				{ name: "bcc_json", typeSql: "TEXT" },
				{ name: "subject", typeSql: "TEXT" },
				{ name: "html", typeSql: "TEXT" },
				{ name: "text", typeSql: "TEXT" },
				{ name: "reply_to_message_id", typeSql: "TEXT", nullable: true },
				{ name: "attachment_ids", typeSql: "TEXT", defaultSql: "DEFAULT '[]'" },
				{ name: "updated_at", typeSql: "INTEGER" },
			],
			migrationDialect,
		),
		createVerifiedIndex(
			"drafts_owner",
			"drafts",
			"CREATE INDEX drafts_owner ON drafts(mailbox_id,author_id,updated_at DESC)",
		),
		createTable(
			schema,
			"send_attempts",
			[
				{ name: "idempotency_key", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "draft_id", typeSql: "TEXT" },
				{ name: "mailbox_id", typeSql: "TEXT REFERENCES mailboxes(id)" },
				{ name: "author_id", typeSql: "TEXT REFERENCES users(id)" },
				{ name: "status", typeSql: "TEXT CHECK (status IN ('pending','sent','failed','unknown'))" },
				{ name: "message_id", typeSql: "TEXT", nullable: true },
				{ name: "error", typeSql: "TEXT", nullable: true },
				{ name: "created_at", typeSql: "INTEGER" },
				{ name: "updated_at", typeSql: "INTEGER" },
			],
			migrationDialect,
		),
		createVerifiedIndex(
			"active_draft_send",
			"send_attempts",
			"CREATE UNIQUE INDEX active_draft_send ON send_attempts(draft_id) WHERE status IN ('pending','sent','unknown')",
		),
		createTable(
			schema,
			"audit_events",
			[
				{ name: "id", typeSql: "TEXT PRIMARY KEY", nullable: true },
				{ name: "org_id", typeSql: "TEXT REFERENCES organizations(id)", nullable: true },
				{ name: "actor_id", typeSql: "TEXT REFERENCES users(id)", nullable: true },
				{ name: "action", typeSql: "TEXT" },
				{ name: "target", typeSql: "TEXT" },
				{ name: "created_at", typeSql: "INTEGER" },
			],
			migrationDialect,
		),
		createVerifiedIndex(
			"audit_org_time",
			"audit_events",
			"CREATE INDEX audit_org_time ON audit_events(org_id,created_at DESC)",
		),
	],
};
