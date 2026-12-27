import {
	AppError,
	agentPermissions,
	hasAgentPermissions,
	type AgentConnection,
	type AgentGrant,
	type AgentGrantInput,
	type AgentPermission,
	type User,
} from "@flaremail/contracts";
import type { Row } from "@libsql/client";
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

function readGrant(record: Row, mailboxId: string): AgentGrant {
	return {
		mailboxId,
		read: Boolean(record.can_read),
		draft: Boolean(record.can_draft),
		send: Boolean(record.can_send),
		reply: Boolean(record.can_reply),
		replyAll: Boolean(record.can_reply_all),
	};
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
	...permissions: [AgentPermission, ...AgentPermission[]]
) {
	const user = await findAgentUser(database, identity);
	const grant = await findRecord(
		database,
		"SELECT * FROM agent_mailbox_grants WHERE connection_id=? AND mailbox_id=?",
		[identity.connectionId, mailboxId],
	);
	const current = grant && readGrant(grant, mailboxId);

	if (!user || !current || !permissions.every((permission) => current[permission])) {
		throw new AppError("FORBIDDEN", "This connection does not have access to that inbox.");
	}

	const mailbox = await requireMailbox(database, user, mailboxId);
	return { user, mailbox };
}

export async function listAgentConnections(database: Database, user: User) {
	const { mailboxes } = await listWorkspace(database, user);
	const accessibleMailboxes = new Map(mailboxes.map((mailbox) => [mailbox.id, mailbox]));
	const result = await database.execute({
		sql: `SELECT c.id,c.client_name,c.client_host,c.created_at,g.*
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
			connection.mailboxes.push(
				Object.assign(readGrant(record, mailbox.id), {
					address: mailbox.address,
					name: mailbox.name,
				}),
			);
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
		sql: "SELECT * FROM agent_mailbox_grants WHERE connection_id=?",
		args: [identity.connectionId],
	});
	const grants = new Map(
		result.rows.map((record) => [readStringField(record, "mailbox_id"), record]),
	);
	return mailboxes.flatMap((mailbox) => {
		const grant = grants.get(mailbox.id);
		return grant
			? [
					Object.assign(readGrant(grant, mailbox.id), {
						address: mailbox.address,
						name: mailbox.name,
					}),
				]
			: [];
	});
}

export async function validateAgentGrants(
	database: Database,
	user: User,
	grants: AgentGrantInput[],
) {
	const { mailboxes } = await listWorkspace(database, user);
	const mailboxIds = new Set(mailboxes.map((mailbox) => mailbox.id));
	const uniqueGrants = new Set(grants.map((grant) => grant.mailboxId));

	if (
		!grants.length ||
		uniqueGrants.size !== grants.length ||
		grants.some((grant) => !mailboxIds.has(grant.mailboxId) || !hasAgentPermissions(grant))
	) {
		throw new AppError("VALIDATION", "Choose permissions for inboxes you can access.");
	}
}

export async function createAgentConnection(
	database: Database,
	user: User,
	client: { id: string; name: string; host: string },
	grants: AgentGrantInput[],
	connectionId: string,
) {
	await validateAgentGrants(database, user, grants);
	await runInTransaction(database, async (transaction) => {
		await transaction.execute({
			sql: "INSERT INTO agent_connections (id,user_id,client_id,client_name,client_host,created_at) VALUES (?,?,?,?,?,?)",
			args: [connectionId, user.id, client.id, client.name, client.host, Date.now()],
		});
		await Promise.all(
			grants.map((grant) => {
				const values = agentPermissions.map((permission) => (grant[permission] ? 1 : 0));
				return transaction.execute({
					sql: `INSERT INTO agent_mailbox_grants
						(connection_id,mailbox_id,can_read,can_draft,can_send,can_reply,can_reply_all)
						VALUES (?,?,?,?,?,?,?)`,
					args: [connectionId, grant.mailboxId, ...values],
				});
			}),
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
	grant: AgentGrantInput,
) {
	await runInTransaction(database, async (transaction) => {
		const record = await findRecord(
			transaction,
			`SELECT g.* FROM agent_mailbox_grants g JOIN agent_connections c ON c.id=g.connection_id
				WHERE g.connection_id=? AND g.mailbox_id=? AND c.user_id=? AND c.revoked_at IS NULL`,
			[connectionId, grant.mailboxId, userId],
		);
		const current = record && readGrant(record, grant.mailboxId);

		if (
			!current ||
			agentPermissions.some((permission) => grant[permission] && !current[permission])
		) {
			throw new AppError("FORBIDDEN", "Reconnect the agent to grant new permissions.");
		}

		const remaining = agentPermissions.map(
			(permission) => grant[permission] ?? current[permission],
		);

		if (remaining.some(Boolean)) {
			await transaction.execute({
				sql: `UPDATE agent_mailbox_grants SET can_read=?,can_draft=?,can_send=?,can_reply=?,can_reply_all=?
					WHERE connection_id=? AND mailbox_id=?`,
				args: [...remaining.map(Number), connectionId, grant.mailboxId],
			});
		} else {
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
