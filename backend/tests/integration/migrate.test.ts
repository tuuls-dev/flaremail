import { expect, it, onTestFinished, spyOn } from "bun:test";
import Database from "libsql";
import { applyMigrations } from "../../scripts/migrate";

function openTestDatabase() {
	const database = new Database(":memory:");
	onTestFinished(() => {
		database.close();
	});
	return database;
}

it("initializes the current schema and leaves it unchanged on reapply", async () => {
	const database = openTestDatabase();
	const firstRun = await applyMigrations(database);
	expect(firstRun.applied).toEqual([1]);
	const bcc = database
		.prepare(
			"SELECT [notnull] AS required, dflt_value FROM pragma_table_info('messages') WHERE name = 'bcc_json'",
		)
		.all();
	expect(bcc).toEqual([{ required: 1, dflt_value: "'[]'" }]);
	const specializedIndexes = database
		.prepare(`
		SELECT name, [unique] AS is_unique, partial FROM pragma_index_list('messages')
			WHERE name = 'messages_mailbox_dedup'
		UNION ALL
		SELECT name, [unique], partial FROM pragma_index_list('labels')
			WHERE name = 'labels_mailbox_name'
		UNION ALL
		SELECT name, [unique], partial FROM pragma_index_list('send_attempts')
			WHERE name = 'active_draft_send'
		ORDER BY name
	`)
		.all();
	expect(specializedIndexes).toEqual([
		{ name: "active_draft_send", is_unique: 1, partial: 1 },
		{ name: "labels_mailbox_name", is_unique: 1, partial: 0 },
		{ name: "messages_mailbox_dedup", is_unique: 1, partial: 0 },
	]);
	const timeIndex = database
		.prepare(
			"SELECT [desc] FROM pragma_index_xinfo('messages_mailbox_time') WHERE name = 'received_at'",
		)
		.pluck()
		.all();
	expect(timeIndex).toEqual([1]);
	expect(() => database.exec("INSERT INTO sessions VALUES ('token', 'missing-user', 0)")).toThrow(
		"FOREIGN KEY",
	);

	database.exec("INSERT INTO instance VALUES (1, 'Kept instance', 0)");
	const secondRun = await applyMigrations(database);
	expect(secondRun.applied).toEqual([]);
	expect(database.prepare("SELECT name FROM instance").pluck().all()).toEqual(["Kept instance"]);
});

it("rejects an existing schema without changing it or writing new history", async () => {
	const database = openTestDatabase();
	database.exec(`
		CREATE TABLE instance (id INTEGER PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL);
		INSERT INTO instance VALUES (1, 'Existing instance', 0);
		CREATE TABLE schema_migrations (name TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at INTEGER NOT NULL);
	`);
	const readSchema = database.prepare("SELECT name, sql FROM sqlite_schema ORDER BY name");
	const before = readSchema.all();
	await expect(applyMigrations(database)).rejects.toThrow("requires an empty database");
	expect(readSchema.all()).toEqual(before);
	expect(database.prepare("SELECT name FROM instance").pluck().all()).toEqual([
		"Existing instance",
	]);
});

it("rolls back both the schema and history if recording the baseline fails", async () => {
	const database = openTestDatabase();
	const execute = database.exec.bind(database);
	const executeSpy = spyOn(database, "exec").mockImplementation((sql) => {
		if (sql.startsWith('INSERT INTO "__migratron_history__"')) {
			throw new Error("Cannot record migration history");
		}

		return execute(sql);
	});

	try {
		await expect(applyMigrations(database)).rejects.toThrow(/migration 1/i);
		expect(database.prepare("SELECT name FROM sqlite_schema").all()).toHaveLength(0);
	} finally {
		executeSpy.mockRestore();
	}

	const retry = await applyMigrations(database);
	expect(retry.applied).toEqual([1]);
});
