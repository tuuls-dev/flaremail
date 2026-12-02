import { applyMigrations as applyMigratromMigrations, type Db } from "migratrom";
import type { Client, Transaction } from "@libsql/client";
import { baselineMigration, migrationDialect } from "../migrations/baseline";
import { runInTransaction } from "../src/platform/database/client";
import { connectScriptDatabase } from "./database";

const historyTable = "__migratron_history__";
const migrations = [baselineMigration];

function adaptMigrationTransaction(transaction: Transaction): Db {
	return {
		async execute(sql) {
			await transaction.execute(sql);
		},
		async queryBool(sql) {
			const { rows, columns } = await transaction.execute(sql);

			if (rows.length !== 1 || columns.length !== 1) {
				throw new Error(`Migration check must return one row and one column: ${sql}`);
			}

			const value = rows[0][0];

			if (value === 1 || value === 1n) return true;
			if (value === 0 || value === 0n) return false;
			throw new Error(`Migration check must return a SQLite boolean (0 or 1): ${sql}`);
		},
		async queryScalar<T>(sql: string) {
			const { rows } = await transaction.execute(sql);
			return rows[0]?.[0] as T | undefined;
		},
		async queryRows<T extends Record<string, unknown>>(sql: string) {
			const { rows } = await transaction.execute(sql);
			return rows as unknown as T[];
		},
		// The fresh-schema check and Migratrom's writes share the same write transaction.
		withTransaction(run) {
			return run();
		},
	};
}

async function requireFreshDatabaseOrMigrationHistory(transaction: Transaction) {
	const { rows } = await transaction.execute({
		sql: `SELECT EXISTS (
				SELECT 1 FROM main.sqlite_schema WHERE type = 'table' AND name = ?
			) AS has_history, EXISTS (
				SELECT 1 FROM main.sqlite_schema
				WHERE name NOT GLOB 'sqlite_*' AND (type <> 'table' OR name <> ?)
			) AS has_schema`,
		args: [historyTable, historyTable],
	});
	const schemaState = rows[0];

	if (!schemaState.has_schema) return;

	if (schemaState.has_history) {
		const history = await transaction.execute({
			sql: `SELECT 1 FROM "${historyTable}" WHERE id = ?`,
			args: [baselineMigration.id],
		});

		if (history.rows.length) return;
	}

	throw new Error("The first Migratrom migration requires an empty database. Use a new database.");
}

export async function migrateDatabase() {
	const database = connectScriptDatabase();

	try {
		await applyMigrations(database);
	} finally {
		database.close();
	}
}

export async function applyMigrations(database: Client) {
	return runInTransaction(database, async (transaction) => {
		await requireFreshDatabaseOrMigrationHistory(transaction);
		return applyMigratromMigrations(migrations, {
			db: adaptMigrationTransaction(transaction),
			dialect: migrationDialect,
			historyTable,
		});
	});
}

if (import.meta.main) {
	await migrateDatabase();
}
