import { createClient } from "@libsql/client";
import { expect, it, spyOn } from "bun:test";
import { applyMigrations } from "../../scripts/migrate";

it("initializes the current schema and leaves it unchanged on reapply", async () => {
	const database = createClient({ url: "file::memory:" });

	try {
		const firstRun = await applyMigrations(database);
		expect(firstRun.applied).toEqual([1]);
		const bcc = await database.execute(
			"SELECT [notnull] AS required, dflt_value FROM pragma_table_info('messages') WHERE name = 'bcc_json'",
		);
		expect(bcc.rows[0].required).toBe(1);
		expect(bcc.rows[0].dflt_value).toBe("'[]'");
		const specializedIndexes = await database.execute(`
			SELECT name, [unique] AS is_unique, partial FROM pragma_index_list('messages')
				WHERE name = 'messages_mailbox_dedup'
			UNION ALL
			SELECT name, [unique], partial FROM pragma_index_list('labels')
				WHERE name = 'labels_mailbox_name'
			UNION ALL
			SELECT name, [unique], partial FROM pragma_index_list('send_attempts')
				WHERE name = 'active_draft_send'
			ORDER BY name
		`);
		const indexDefinitions = specializedIndexes.rows.map(({ name, is_unique, partial }) => ({
			name,
			is_unique,
			partial,
		}));
		expect(indexDefinitions).toEqual([
			{ name: "active_draft_send", is_unique: 1, partial: 1 },
			{ name: "labels_mailbox_name", is_unique: 1, partial: 0 },
			{ name: "messages_mailbox_dedup", is_unique: 1, partial: 0 },
		]);
		const timeIndex = await database.execute(
			"SELECT [desc] FROM pragma_index_xinfo('messages_mailbox_time') WHERE name = 'received_at'",
		);
		expect(timeIndex.rows[0].desc).toBe(1);
		await expect(
			database.execute("INSERT INTO sessions VALUES ('token', 'missing-user', 0)"),
		).rejects.toThrow("FOREIGN KEY");

		await database.execute("INSERT INTO instance VALUES (1, 'Kept instance', 0)");
		const secondRun = await applyMigrations(database);
		expect(secondRun.applied).toEqual([]);
		const instances = await database.execute("SELECT name FROM instance");
		expect(instances.rows[0].name).toBe("Kept instance");
	} finally {
		database.close();
	}
});

it("rejects an existing schema without changing it or writing new history", async () => {
	const database = createClient({ url: "file::memory:" });

	try {
		await database.executeMultiple(`
			CREATE TABLE instance (id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
			INSERT INTO instance VALUES (1, 'Existing instance', 0);
			CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL);
		`);
		const before = await database.execute("SELECT name, sql FROM sqlite_schema ORDER BY name");
		await expect(applyMigrations(database)).rejects.toThrow("requires an empty database");
		const after = await database.execute("SELECT name, sql FROM sqlite_schema ORDER BY name");
		expect(after.rows).toEqual(before.rows);
		const instances = await database.execute("SELECT name FROM instance");
		expect(instances.rows[0].name).toBe("Existing instance");
	} finally {
		database.close();
	}
});

it("rolls back both the schema and history if recording the baseline fails", async () => {
	const database = createClient({ url: "file::memory:" });
	const openTransaction = database.transaction.bind(database);
	const transactionSpy = spyOn(database, "transaction").mockImplementationOnce(async () => {
		const transaction = await openTransaction("write");
		const execute = transaction.execute.bind(transaction);
		spyOn(transaction, "execute").mockImplementation((statement) => {
			if (
				typeof statement === "string" &&
				statement.startsWith('INSERT INTO "__migratron_history__"')
			) {
				return Promise.reject(new Error("Cannot record migration history"));
			}

			return execute(statement);
		});
		return transaction;
	});

	try {
		await expect(applyMigrations(database)).rejects.toThrow(/migration 1/i);
		const schema = await database.execute("SELECT name FROM sqlite_schema");
		expect(schema.rows).toHaveLength(0);
		const retry = await applyMigrations(database);
		expect(retry.applied).toEqual([1]);
	} finally {
		transactionSpy.mockRestore();
		database.close();
	}
});
