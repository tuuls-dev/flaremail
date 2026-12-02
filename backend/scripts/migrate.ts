import Database from "libsql";
import { applyMigrations as applyMigratromMigrations, type Db } from "migratrom";
import { libsqlAdapter } from "migratrom/adapters/sqlite";
import { baselineMigration, migrationDialect } from "../migrations/baseline";
import { readScriptDatabaseConfiguration } from "./database";

const historyTable = "__migratron_history__";
const migrations = [baselineMigration];

async function requireFreshDatabaseOrMigrationHistory(database: Db) {
	const objects = await database.queryRows<{ name: string; type: string }>(
		"SELECT name, type FROM main.sqlite_schema WHERE name NOT GLOB 'sqlite_*'",
	);

	if (!objects.length) return;
	const hasHistory = objects.some(({ name, type }) => name === historyTable && type === "table");

	if (hasHistory) {
		if (objects.length === 1) return;
		const hasBaseline = await database.queryBool(
			`SELECT EXISTS (SELECT 1 FROM "${historyTable}" WHERE id = ${baselineMigration.id})`,
		);

		if (hasBaseline) return;
	}

	throw new Error("The first Migratrom migration requires an empty database. Use a new database.");
}

export async function migrateDatabase({ url, authToken } = readScriptDatabaseConfiguration()) {
	const databaseUrl = new URL(url);

	if (!databaseUrl.hostname || !["libsql:", "https:", "http:"].includes(databaseUrl.protocol)) {
		throw new Error("TURSO_DATABASE_URL must point to a libSQL server.");
	}

	const options: Database.Options & { authToken: string } = { authToken };
	const database = new Database(url, options);

	try {
		await applyMigrations(database);
	} finally {
		database.close();
	}
}

export async function applyMigrations(database: Database.Database) {
	const migrationDatabase = libsqlAdapter(database);
	return migrationDatabase.withTransaction(async () => {
		await requireFreshDatabaseOrMigrationHistory(migrationDatabase);
		return applyMigratromMigrations(migrations, {
			db: migrationDatabase,
			dialect: migrationDialect,
			historyTable,
		});
	});
}

if (import.meta.main) {
	await migrateDatabase();
}
