import { AppError, type AgentConnection, type AgentGrant, type User } from "@flaremail/contracts";
import {
	findRecord,
	readNumberField,
	readStringField,
	runInTransaction,
	type Database,
	type Executor,
} from "../../platform/database/client";
import { recordAuditEvent } from "../audit/index";
import { mapUserRecord } from "../identity/index";
import { requireMailbox } from "../mailboxes/index";
import { listWorkspace } from "../organizations/index";

export interface AgentIdentity {
	connectionId: string;
	userId: string;
	clientId: string;
}

export async function findAgentUser(database: Executor, identity: AgentIdentity) {
	const record = await findRecord(
		database,
		`SELECT u.* FROM agent_connections c JOIN users u ON u.id=c.user_id
		WHERE c.id=? AND c.user_id=? AND c.client_id=? AND c.revoked_at IS NULL
		AND u.disabled=0 AND u.must_change_password=0`,
		[identity.connectionId, identity.userId, identity.clientId],
	);
	return record ? mapUserRecord(record) : null;
}

export async function requireAgentMailbox(
	database: Executor,
	identity: AgentIdentity,
	mailboxId: string,
	permission: "read" | "draft",
) {
	const user = await findAgentUser(database, identity);
	const grant = await findRecord(
		database,
		"SELECT can_read,can_draft FROM agent_mailbox_grants WHERE connection_id=? AND mailbox_id=?",
		[identity.connectionId, mailboxId],
	);
	const permissionField = permission === "read" ? "can_read" : "can_draft";
	const canAccess = grant && readNumberField(grant, permissionField);

	if (!user || !canAccess) {
		throw new AppError("FORBIDDEN", "This connection does not have access to that inbox.");
	}

	const mailbox = await requireMailbox(database, user, mailboxId);
	return { user, mailbox };
}

export async function listAgentConnections(database: Database, user: User) {
	const { mailboxes } = await listWorkspace(database, user);
	const accessibleMailboxes = new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox]));
	const result = await database.execute({
		sql: `SELECT c.id,c.client_name,c.client_host,c.created_at,g.mailbox_id,g.can_read,g.can_draft
		FROM agent_connections c LEFT JOIN agent_mailbox_grants g ON g.connection_id=c.id
		WHERE c.user_id=? AND c.revoked_at IS NULL ORDER BY c.created_at DESC,c.id,g.mailbox_id`,
		args: [user.id],
	});
	const connections = new Map<string, AgentConnection>();

	for (const record of result.rows) {
		const connectionId = readStringField(record, "id");
		const connection = connections.get(connectionId) ?? {
			id: connectionId,
			clientName: readStringField(record, "client_name"),
			clientHost: readStringField(record, "client_host"),
			createdAt: readNumberField(record, "created_at"),
			mailboxes: [],
		};
		const mailbox = accessibleMailboxes.get(readStringField(record, "mailbox_id"));

		if (mailbox) {
			connection.mailboxes.push({
				mailboxId: mailbox.id,
				address: mailbox.address,
				name: mailbox.name,
				read: Boolean(record.can_read),
				draft: Boolean(record.can_draft),
			});
		}

		connections.set(connectionId, connection);
	}

	return [...connections.values()];
}

export async function listAgentInboxes(database: Database, identity: AgentIdentity) {
	const user = await findAgentUser(database, identity);

	if (!user) {
		throw new AppError("FORBIDDEN", "This connection is no longer active.");
	}

	const { mailboxes } = await listWorkspace(database, user);
	const result = await database.execute({
		sql: "SELECT mailbox_id,can_read,can_draft FROM agent_mailbox_grants WHERE connection_id=?",
		args: [identity.connectionId],
	});
	const grants = new Map(
		result.rows.map((record) => [readStringField(record, "mailbox_id"), record]),
	);
	return mailboxes.flatMap((mailbox) => {
		const grant = grants.get(mailbox.id);
		return grant
			? [
					{
						mailboxId: mailbox.id,
						address: mailbox.address,
						name: mailbox.name,
						read: Boolean(grant.can_read),
						draft: Boolean(grant.can_draft),
					},
				]
			: [];
	});
}

export async function validateAgentGrants(database: Database, user: User, grants: AgentGrant[]) {
	const { mailboxes } = await listWorkspace(database, user);
	const mailboxIds = new Set(mailboxes.map((mailbox) => mailbox.id));
	const uniqueGrants = new Set(grants.map((grant) => grant.mailboxId));

	if (
		!grants.length ||
		uniqueGrants.size !== grants.length ||
		grants.some((grant) => !mailboxIds.has(grant.mailboxId) || (!grant.read && !grant.draft))
	) {
		throw new AppError("VALIDATION", "Choose permissions for inboxes you can access.");
	}
}

export async function createAgentConnection(
	database: Database,
	user: User,
	client: { id: string; name: string; host: string },
	grants: AgentGrant[],
	connectionId: string,
) {
	await validateAgentGrants(database, user, grants);
	await runInTransaction(database, async (transaction) => {
		await transaction.execute({
			sql: "INSERT INTO agent_connections (id,user_id,client_id,client_name,client_host,created_at) VALUES (?,?,?,?,?,?)",
			args: [connectionId, user.id, client.id, client.name, client.host, Date.now()],
		});
		await Promise.all(
			grants.map((grant) =>
				transaction.execute({
					sql: "INSERT INTO agent_mailbox_grants (connection_id,mailbox_id,can_read,can_draft) VALUES (?,?,?,?)",
					args: [connectionId, grant.mailboxId, Number(grant.read), Number(grant.draft)],
				}),
			),
		);
		await recordAuditEvent(transaction, user.id, null, "agent.connect", connectionId);
	});
	return connectionId;
}

export async function revokeAgentConnection(
	database: Database,
	userId: string,
	connectionId: string,
) {
	await runInTransaction(database, async (transaction) => {
		const result = await transaction.execute({
			sql: "UPDATE agent_connections SET revoked_at=? WHERE id=? AND user_id=? AND revoked_at IS NULL",
			args: [Date.now(), connectionId, userId],
		});

		if (result.rowsAffected) {
			await recordAuditEvent(transaction, userId, null, "agent.revoke", connectionId);
		}
	});
}

export async function reduceAgentGrant(
	database: Database,
	userId: string,
	connectionId: string,
	grant: AgentGrant,
) {
	await runInTransaction(database, async (transaction) => {
		const args = [Number(grant.read), Number(grant.draft), connectionId, grant.mailboxId];
		const updated = await transaction.execute({
			sql: `UPDATE agent_mailbox_grants SET can_read=?,can_draft=?
			WHERE connection_id=? AND mailbox_id=? AND can_read>=? AND can_draft>=?
			AND EXISTS (SELECT 1 FROM agent_connections WHERE id=? AND user_id=? AND revoked_at IS NULL)`,
			args: [...args, Number(grant.read), Number(grant.draft), connectionId, userId],
		});

		if (!updated.rowsAffected) {
			throw new AppError("FORBIDDEN", "Reconnect the agent to grant new permissions.");
		}

		if (!grant.read && !grant.draft) {
			await transaction.execute({
				sql: "DELETE FROM agent_mailbox_grants WHERE connection_id=? AND mailbox_id=?",
				args: [connectionId, grant.mailboxId],
			});
		}

		await recordAuditEvent(
			transaction,
			userId,
			null,
			"agent.reduce_grant",
			`${connectionId}/${grant.mailboxId}`,
		);
	});
}

export async function reserveAgentRequest(database: Executor, identity: AgentIdentity) {
	const minutesSinceEpoch = Date.now() / 60_000;
	const currentWindow = Math.floor(minutesSinceEpoch);
	const result = await database.execute({
		sql: `UPDATE agent_connections
		SET request_count=CASE WHEN request_window=? THEN request_count+1 ELSE 1 END, request_window=?
		WHERE id=? AND revoked_at IS NULL AND (request_window<>? OR request_count<120)`,
		args: [currentWindow, currentWindow, identity.connectionId, currentWindow],
	});
	return result.rowsAffected > 0;
}
