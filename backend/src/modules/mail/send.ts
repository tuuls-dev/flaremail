/* eslint-disable no-await-in-loop -- Sequential transaction operations and bounded binary transfers must not execute concurrently. */
import {
	AppError,
	MAX_MESSAGE_SIZE,
	email,
	estimateEncodedBodySize,
	estimateEncodedAttachmentSize,
} from "@flaremail/contracts";
import type { User, Params, Result, Draft, Mailbox } from "@flaremail/contracts";
import type { Row } from "@libsql/client";
import {
	findRecord,
	readStringField,
	readNumberField,
	runInTransaction,
} from "../../platform/database/client";
import type { Database, Executor } from "../../platform/database/client";
import { requireMailbox } from "../mailboxes/index";
import { assertDraftEditable, findDraft, mapDraftRecord } from "./drafts";
import { readBlob } from "./blobs";
import { encodeBase64 } from "../../platform/email/sender";
import type { Sender, OutgoingEmail } from "../../platform/email/sender";
import { logEvent } from "../../platform/observability/log";
type Outcome = Result<"mail.send">;

export type MailToSend = Pick<
	Draft,
	| "mailboxId"
	| "to"
	| "cc"
	| "bcc"
	| "subject"
	| "text"
	| "html"
	| "attachmentIds"
	| "replyToMessageId"
> & {
	draftId?: string;
	replyThreadId?: string;
};

type SendIdentity = Pick<Params<"mail.send">, "mailboxId" | "idempotencyKey">;

function readSendOutcome(record: Row): Outcome {
	const stale =
		record.status === "pending" && Date.now() - readNumberField(record, "updated_at") > 120000;
	return {
		status: stale ? "unknown" : (record.status as Outcome["status"]),
		messageId: record.message_id ? readStringField(record, "message_id") : null,
		error: stale
			? "The provider outcome is unknown. Check delivery logs before sending a new message."
			: (record.error as string | null),
	};
}

async function loadOutgoing(
	database: Executor,
	message: MailToSend,
	address: string,
): Promise<OutgoingEmail> {
	if (!message.to.length && !message.cc.length && !message.bcc.length) {
		throw new AppError("VALIDATION", "Add at least one recipient.");
	}

	validateRecipients(message);

	let size = estimateEncodedBodySize(message.subject, message.html, message.text);
	const attachments: OutgoingEmail["attachments"] = [];

	for (const attachmentId of message.attachmentIds) {
		const blob = await findRecord(database, "SELECT * FROM blobs WHERE id=? AND draft_id=?", [
			attachmentId,
			message.draftId ?? null,
		]);

		if (!blob) {
			throw new AppError("VALIDATION", "Attachment is unavailable.");
		}

		size += estimateEncodedAttachmentSize(readNumberField(blob, "size"));

		if (size > MAX_MESSAGE_SIZE) {
			throw new AppError("VALIDATION", "Encoded message exceeds the 5 MiB sending limit.");
		}

		const bytes = await readBlob(database, attachmentId);
		attachments.push(buildOutgoingAttachment(blob, bytes));
	}

	if (size > MAX_MESSAGE_SIZE) {
		throw new AppError("VALIDATION", "Message is too large.");
	}

	const headers: Record<string, string> = {};

	if (message.replyToMessageId) {
		headers["In-Reply-To"] = message.replyToMessageId;
		headers.References = message.replyToMessageId;
	}

	return {
		from: address,
		to: message.to,
		cc: message.cc,
		bcc: message.bcc,
		subject: message.subject,
		text: message.text,
		html: message.html,
		headers,
		attachments,
	};
}

async function recordSent(
	transactionDatabase: Executor,
	message: MailToSend,
	address: string,
	name: string,
	messageId: string,
) {
	const id = crypto.randomUUID();
	const parent =
		!message.replyThreadId && message.replyToMessageId
			? await findRecord(
					transactionDatabase,
					"SELECT thread_id FROM messages WHERE mailbox_id=? AND message_id=? LIMIT 1",
					[message.mailboxId, message.replyToMessageId],
				)
			: undefined;
	await transactionDatabase.execute({
		sql: "INSERT INTO messages (id,mailbox_id,thread_id,message_id,in_reply_to,subject,sender,sender_name,to_json,cc_json,bcc_json,text,html,snippet,received_at,direction,folder,unread) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,'outbound','sent',0)",
		args: [
			id,
			message.mailboxId,
			message.replyThreadId ?? (parent ? readStringField(parent, "thread_id") : id),
			messageId,
			message.replyToMessageId ?? "",
			message.subject,
			address,
			name,
			JSON.stringify(message.to),
			JSON.stringify(message.cc),
			JSON.stringify(message.bcc),
			message.text,
			message.html,
			message.text.replace(/\s+/g, " ").slice(0, 240),
			Date.now(),
		],
	});

	for (const blobId of message.attachmentIds) {
		await transactionDatabase.execute({
			sql: "INSERT INTO message_attachments (message_id,blob_id) VALUES (?,?)",
			args: [id, blobId],
		});
	}

	if (message.draftId) {
		await transactionDatabase.execute({
			sql: "DELETE FROM drafts WHERE id=?",
			args: [message.draftId],
		});
	}
}

async function requireReadyDomain(database: Executor, mailboxId: string) {
	const domain = await findRecord(
		database,
		"SELECT ready FROM domains WHERE id=(SELECT domain_id FROM mailboxes WHERE id=?)",
		[mailboxId],
	);

	if (!domain?.ready) {
		throw new AppError("VALIDATION", "An administrator must complete domain setup before sending.");
	}
}

function findSendAttempt(database: Executor, input: SendIdentity, userId: string) {
	return findRecord(
		database,
		"SELECT * FROM send_attempts WHERE idempotency_key=? AND mailbox_id=? AND author_id=?",
		[input.idempotencyKey, input.mailboxId, userId],
	);
}

export async function sendMail(
	database: Database,
	user: User | null,
	input: Params<"mail.send">,
	sender: Sender,
): Promise<Outcome> {
	const mailbox = await requireMailbox(database, user, input.mailboxId);
	const existing = await findSendAttempt(database, input, user!.id);

	if (existing) {
		return readSendOutcome(existing);
	}

	await requireReadyDomain(database, input.mailboxId);

	const record = await findDraft(database, input.draftId, input.mailboxId, user!.id);

	if (!record) {
		throw new AppError("NOT_FOUND", "Draft not found.");
	}

	const draft = mapDraftRecord(record);

	if (draft.version !== input.version) {
		throw new AppError("CONFLICT", "Draft changed. Save and review it before sending.");
	}

	const message = Object.assign({}, draft, { draftId: draft.id });
	const outgoing = await loadOutgoing(database, message, mailbox.address);
	const reserved = await reserveSendAttempt(database, user!.id, input);

	if (reserved) {
		return reserved;
	}

	return dispatchSendAttempt(database, sender, input.idempotencyKey, message, mailbox, outgoing);
}

export async function sendAuthorizedMail(
	database: Database,
	sender: Sender,
	input: SendIdentity & { fingerprint: string },
	authorize: (transaction: Executor) => Promise<{ mailbox: Mailbox; user: User }>,
	prepareMessage: (transaction: Executor, mailbox: Mailbox, user: User) => Promise<MailToSend>,
): Promise<Outcome> {
	const reservation = await runInTransaction(database, async (transaction) => {
		const { mailbox, user } = await authorize(transaction);
		const existing = await findSendAttempt(transaction, input, user.id);

		if (existing) {
			if (existing.agent_request_fingerprint !== input.fingerprint) {
				throw new AppError(
					"CONFLICT",
					"This idempotency key was already used for a different request.",
				);
			}

			return { outcome: readSendOutcome(existing) };
		}

		await requireReadyDomain(transaction, mailbox.id);
		const message = await prepareMessage(transaction, mailbox, user);

		if (message.draftId) {
			await assertDraftEditable(transaction, message.draftId);
		}

		const outgoing = await loadOutgoing(transaction, message, mailbox.address);
		await recordPendingSend(transaction, input, user.id, message.draftId, input.fingerprint);
		return { message, mailbox, outgoing };
	});

	if (reservation.outcome) {
		return reservation.outcome;
	}

	return dispatchSendAttempt(
		database,
		sender,
		input.idempotencyKey,
		reservation.message,
		reservation.mailbox,
		reservation.outgoing,
	);
}

async function dispatchSendAttempt(
	database: Database,
	sender: Sender,
	attemptId: string,
	message: MailToSend,
	mailbox: Mailbox,
	outgoing: OutgoingEmail,
): Promise<Outcome> {
	let providerId: string;

	try {
		const accepted = await sender.send(outgoing);
		providerId = accepted.messageId;
	} catch (error) {
		return recordProviderFailure(database, attemptId, error, Boolean(message.draftId));
	}

	try {
		await runInTransaction(database, async (transactionDatabase) => {
			await recordSent(transactionDatabase, message, mailbox.address, mailbox.name, providerId);
			await transactionDatabase.execute({
				sql: "UPDATE send_attempts SET status='sent',message_id=?,updated_at=? WHERE idempotency_key=?",
				args: [providerId, Date.now(), attemptId],
			});
		});
	} catch (error) {
		logEvent("send.persistence_failed", {
			attemptId,
			providerId,
			errorType: error instanceof Error ? error.name : "unknown",
		});

		try {
			await database.execute({
				sql: "UPDATE send_attempts SET status='unknown',message_id=?,error='Provider accepted; local persistence failed.',updated_at=? WHERE idempotency_key=?",
				args: [providerId, Date.now(), attemptId],
			});
		} catch (error) {
			logEvent("send.reservation_update_failed", {
				attemptId,
				errorType: error instanceof Error ? error.name : "unknown",
			});
			/* Keep the reservation: never automatically resend an accepted message. */
		}

		return {
			status: "unknown",
			messageId: providerId,
			error: "Provider accepted the message, but saving Sent failed. Do not resend.",
		};
	}

	return { status: "sent", messageId: providerId, error: null };
}

async function reserveSendAttempt(database: Database, userId: string, input: Params<"mail.send">) {
	return runInTransaction(database, async (transactionDatabase) => {
		const active = await findRecord(
			transactionDatabase,
			"SELECT * FROM send_attempts WHERE draft_id=? AND status IN ('pending','sent','unknown')",
			[input.draftId],
		);

		if (active) {
			return readSendOutcome(active);
		}

		const current = await findDraft(transactionDatabase, input.draftId, input.mailboxId, userId);

		if (!current || readNumberField(current, "version") !== input.version) {
			throw new AppError("CONFLICT", "Draft changed. Save and review it before sending.");
		}

		await recordPendingSend(transactionDatabase, input, userId, input.draftId);
		return null;
	});
}

async function recordPendingSend(
	database: Executor,
	input: SendIdentity,
	userId: string,
	draftId?: string,
	fingerprint?: string,
) {
	const now = Date.now();
	// Direct sends have no draft to lock, but the attempt table requires a unique draft reference.
	const draftReference = draftId ?? `mcp-direct:${crypto.randomUUID()}`;
	await database.execute({
		sql: `INSERT INTO send_attempts
			(idempotency_key,draft_id,mailbox_id,author_id,status,created_at,updated_at,agent_request_fingerprint)
			VALUES (?,?,?,?,'pending',?,?,?)`,
		args: [
			input.idempotencyKey,
			draftReference,
			input.mailboxId,
			userId,
			now,
			now,
			fingerprint ?? null,
		],
	});
}

async function recordProviderFailure(
	database: Database,
	attemptId: string,
	error: unknown,
	hasDraft: boolean,
): Promise<Outcome> {
	const code = error instanceof Error && "code" in error ? String(error.code) : "";
	const rejected = [
		"E_VALIDATION_ERROR",
		"E_FIELD_MISSING",
		"E_TOO_MANY_RECIPIENTS",
		"E_TOO_MANY_ATTACHMENTS",
		"E_SENDER_NOT_VERIFIED",
		"E_RECIPIENT_NOT_ALLOWED",
		"E_RECIPIENT_SUPPRESSED",
		"E_SENDER_DOMAIN_NOT_AVAILABLE",
		"E_CONTENT_TOO_LARGE",
		"E_RATE_LIMIT_EXCEEDED",
		"E_DAILY_LIMIT_EXCEEDED",
		"E_HEADER_NOT_ALLOWED",
		"E_HEADER_VALUE_INVALID",
	].includes(code);
	const status = rejected ? "failed" : "unknown";
	const message = rejected
		? `Provider rejected this message (${code}).${hasDraft ? " Your draft is safe." : ""}`
		: "Delivery outcome is unknown. Check provider logs before sending a new message.";
	await database.execute({
		sql: "UPDATE send_attempts SET status=?,error=?,updated_at=? WHERE idempotency_key=?",
		args: [status, message, Date.now(), attemptId],
	});
	return { status, messageId: null, error: message };
}

function validateRecipients(message: MailToSend) {
	const allRecipients = message.to.concat(message.cc, message.bcc);

	if (allRecipients.some((recipient) => !email.safeParse(recipient).success)) {
		throw new AppError("VALIDATION", "Check the recipient email addresses before sending.");
	}

	if (allRecipients.length > 50) {
		throw new AppError("VALIDATION", "A message may have at most 50 recipients.");
	}
}

function buildOutgoingAttachment(
	blob: Row,
	bytes: Uint8Array,
): OutgoingEmail["attachments"][number] {
	const common = {
		filename: readStringField(blob, "filename"),
		type: readStringField(blob, "content_type"),
		content: encodeBase64(bytes),
	};

	if (blob.content_id) {
		return Object.assign(common, {
			disposition: "inline" as const,
			contentId: readStringField(blob, "content_id"),
		});
	}

	return Object.assign(common, { disposition: "attachment" as const });
}
