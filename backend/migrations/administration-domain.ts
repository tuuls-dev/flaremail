import { addColumn, rawSql, type Migration } from "migratrom";
import { migrationDialect } from "./baseline";

export const administrationDomainMigration: Migration = {
	id: 4,
	parentId: 3,
	operations: [
		addColumn(
			"main",
			"domains",
			{
				name: "administration_domain",
				typeSql: "INTEGER CHECK (administration_domain IN (0,1))",
				defaultSql: "DEFAULT 0",
			},
			migrationDialect,
		),
		rawSql({
			id: "index.domains.domains_administration_org",
			label: "Enforce one administration domain per organization",
			execute: [
				{
					sql: "CREATE UNIQUE INDEX domains_administration_org ON domains(org_id) WHERE administration_domain = 1",
				},
			],
			postcheck: [
				{
					sql: "SELECT EXISTS (SELECT 1 FROM main.sqlite_schema WHERE type = 'index' AND name = 'domains_administration_org' AND tbl_name = 'domains')",
				},
			],
		}),
	],
};
