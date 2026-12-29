import { describe, expect, it } from "bun:test";
import Database from "libsql";
import { applyMigrations as applyMigrationList } from "migratrom";
import { libsqlAdapter } from "migratrom/adapters/sqlite";
import { agentConnectionsMigration } from "../../migrations/agent-connections";
import { baselineMigration, migrationDialect } from "../../migrations/baseline";
import { applyMigrations } from "../../scripts/migrate";
import { parseDevelopmentDatabaseConfiguration, resetDatabase } from "../../scripts/reset-devdb";
import { createTestFixture, createTestMailbox, testPassword } from "./helpers";

const developmentConfiguration = [
	"TURSO_DATABASE_URL=libsql://flaremail-development-team.turso.io",
	"TURSO_AUTH_TOKEN=example-test-token",
].join("\n");

it("upgrades existing connections without granting new outbound access", async () => {
	const legacy = new Database(":memory:");

	try {
		const db = libsqlAdapter(legacy);
		await db.withTransaction(() =>
			applyMigrationList([baselineMigration, agentConnectionsMigration], {
				db,
				dialect: migrationDialect,
			}),
		);
		legacy.exec(`
			INSERT INTO users (id,email,name,password_hash,created_at)
				VALUES ('user','user@example.net','User','unused',0);
			INSERT INTO organizations (id,name,created_at) VALUES ('org','Org',0);
			INSERT INTO domains (id,org_id,name) VALUES ('domain','org','example.net');
			INSERT INTO mailboxes (id,org_id,domain_id,address,name)
				VALUES ('mailbox','org','domain','inbox@example.net','Inbox');
			INSERT INTO agent_connections (id,user_id,client_id,client_name,client_host,created_at)
				VALUES ('connection','user','client','Client','example.net',0);
			INSERT INTO agent_mailbox_grants (connection_id,mailbox_id,can_read,can_draft)
				VALUES ('connection','mailbox',1,1);
			INSERT INTO send_attempts (idempotency_key,draft_id,mailbox_id,author_id,status,created_at,updated_at)
				VALUES ('legacy-key','draft','mailbox','user','sent',0,0);
		`);

		await applyMigrations(legacy);
		expect(
			legacy.prepare("SELECT administration_domain FROM domains WHERE id='domain'").get(),
		).toMatchObject({
			administration_domain: 0,
		});
		expect(legacy.prepare("SELECT * FROM agent_mailbox_grants").get()).toMatchObject({
			connection_id: "connection",
			mailbox_id: "mailbox",
			can_read: 1,
			can_draft: 1,
			can_send: 0,
			can_reply: 0,
			can_reply_all: 0,
		});
		expect(legacy.prepare("SELECT * FROM send_attempts").get()).toMatchObject({
			idempotency_key: "legacy-key",
			status: "sent",
			agent_request_fingerprint: null,
		});
	} finally {
		legacy.close();
	}
});

describe("development database reset", () => {
	it("reads the development configuration without using shell database overrides", () => {
		const configuration = parseDevelopmentDatabaseConfiguration(
			developmentConfiguration,
			"development",
		);
		expect(configuration).toEqual({
			url: "libsql://flaremail-development-team.turso.io",
			authToken: "example-test-token",
		});
	});
	it("refuses production mode, production names, non-Turso hosts, and missing credentials", () => {
		expect(() =>
			parseDevelopmentDatabaseConfiguration(developmentConfiguration, "production"),
		).toThrow("production mode");
		expect(() => parseDevelopmentDatabaseConfiguration(developmentConfiguration)).toThrow(
			"NODE_ENV unset",
		);
		const productionConfiguration = developmentConfiguration.replace("development", "production");
		expect(() =>
			parseDevelopmentDatabaseConfiguration(productionConfiguration, "development"),
		).toThrow("dev or development in its name");
		const untrustedConfiguration = developmentConfiguration.replace(".turso.io", ".example.com");
		expect(() =>
			parseDevelopmentDatabaseConfiguration(untrustedConfiguration, "development"),
		).toThrow("Refusing to reset");
		expect(() =>
			parseDevelopmentDatabaseConfiguration(
				"TURSO_DATABASE_URL=libsql://dev.turso.io",
				"development",
			),
		).toThrow("TURSO_AUTH_TOKEN");
	});
	it("removes linked data, rebuilds the current schema, and makes public setup available again", async () => {
		const fixture = await createTestFixture();

		try {
			const { mailbox } = await createTestMailbox(fixture);
			await fixture.database.batch([
				{
					sql: "INSERT INTO blobs (id,mailbox_id,filename,content_type,size,created_at) VALUES ('test-blob',?,'test.txt','text/plain',3,?)",
					args: [mailbox.id, Date.now()],
				},
				{
					sql: "INSERT INTO blob_chunks (blob_id,chunk_index,bytes) VALUES ('test-blob',0,?)",
					args: [new Uint8Array([1, 2, 3])],
				},
				'CREATE TABLE "quoted""table" (id INTEGER PRIMARY KEY, mailbox_id TEXT REFERENCES mailboxes(id))',
			]);
			await resetDatabase(fixture.database, fixture.rebuildSchema);
			const status = await fixture.invokeRpc("instance.status", {}, { token: "" });
			expect(status.body.result).toEqual({ initialized: false, name: "Flaremail" });
			const users = await fixture.database.execute("SELECT COUNT(*) AS count FROM users");
			expect(users.rows[0].count).toBe(0);
			const chunks = await fixture.database.execute("SELECT COUNT(*) AS count FROM blob_chunks");
			expect(chunks.rows[0].count).toBe(0);
			const migrations = await fixture.database.execute(
				"SELECT id, parent_id FROM __migratron_history__ ORDER BY id",
			);
			const migrationHistory = migrations.rows.map(({ id, parent_id }) => ({ id, parent_id }));
			expect(migrationHistory).toEqual([
				{ id: 1, parent_id: null },
				{ id: 2, parent_id: 1 },
				{ id: 3, parent_id: 2 },
				{ id: 4, parent_id: 3 },
			]);
			const foreignKeyViolations = await fixture.database.execute("PRAGMA foreign_key_check");
			expect(foreignKeyViolations.rows).toHaveLength(0);
			const setup = await fixture.invokeRpc(
				"instance.setup",
				{
					instanceName: "Fresh instance",
					name: "New admin",
					email: "new@example.com",
					password: testPassword,
				},
				{ token: "" },
			);
			expect(setup.body.error).toBeUndefined();
			expect(setup.response.headers.get("set-cookie")).toContain("flaremail_session=");
			await resetDatabase(fixture.database, fixture.rebuildSchema);
			const repeatedStatus = await fixture.invokeRpc("instance.status", {}, { token: "" });
			expect(repeatedStatus.body.result).toEqual({ initialized: false, name: "Flaremail" });
		} finally {
			fixture.database.close();
		}
	});
	it("rolls back dropped tables if dependency ordering fails", async () => {
		const fixture = await createTestFixture();

		try {
			await fixture.database.executeMultiple(
				"CREATE TABLE cycle_a (id INTEGER PRIMARY KEY, b_id INTEGER REFERENCES cycle_b(id)); CREATE TABLE cycle_b (id INTEGER PRIMARY KEY, a_id INTEGER REFERENCES cycle_a(id));",
			);
			await expect(resetDatabase(fixture.database, fixture.rebuildSchema)).rejects.toThrow(
				"circular table dependencies",
			);
			const users = await fixture.database.execute("SELECT COUNT(*) AS count FROM users");
			expect(users.rows[0].count).toBe(1);
			const cycleTables = await fixture.database.execute(
				"SELECT name FROM sqlite_schema WHERE name IN ('cycle_a','cycle_b')",
			);
			expect(cycleTables.rows).toHaveLength(2);
		} finally {
			fixture.database.close();
		}
	});
});
