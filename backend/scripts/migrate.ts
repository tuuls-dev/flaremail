import Database from "libsql";
import { applyMigrations as applyMigratromMigrations } from "migratrom";
import { libsqlAdapter } from "migratrom/adapters/sqlite";
import { baselineMigration, migrationDialect } from "../migrations/baseline";
import { agentConnectionsMigration } from "../migrations/agent-connections";
import { agentOutboundMigration } from "../migrations/agent-outbound";
import { administrationDomainMigration } from "../migrations/administration-domain";
import { readScriptDatabaseConfiguration } from "./database";

const migrations = [
	baselineMigration,
	agentConnectionsMigration,
	agentOutboundMigration,
	administrationDomainMigration,
];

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
	return migrationDatabase.withTransaction(() =>
		applyMigratromMigrations(migrations, {
			db: migrationDatabase,
			dialect: migrationDialect,
		}),
	);
}

if (import.meta.main) {
	await migrateDatabase();
}
