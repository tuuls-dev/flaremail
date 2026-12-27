import { AppError, email, type Draft, type Mailbox } from "@flaremail/contracts";
import type { Row } from "@libsql/client";
import {
	findRecord,
	parseJsonField,
	readStringField,
	type Database,
	type Executor,
} from "../../platform/database/client";
import { encodeBase64, type Sender } from "../../platform/email/sender";
import { recordAuditEvent } from "../audit/index";
import { sendAuthorizedMail, type MailToSend } from "../mail/index";
import { requireAgentMailbox, type AgentIdentity } from "./connections";
import { getOwnedAgentDraft, renderDraftText } from "./mail";

type ReplyMode = "reply" | "replyAll";
type SendMode = "send" | ReplyMode;
type AgentSendInput = { mailboxId: string; idempotencyKey: string } & (
	| { mode: "send"; to: string[]; cc: string[]; bcc: string[]; subject: string; text: string }
	| { mode: ReplyMode; replyToId: string; text: string }
	| { mode: SendMode; draftId: string; version: number }
);

export async function sendAgentMail(
	database: Database,
	identity: AgentIdentity,
	sender: Sender,
	input: AgentSendInput,
) {
	const idempotencyKey = input.idempotencyKey.toLowerCase();
	const scopedKey = JSON.stringify(["mcp", identity.connectionId, input.mailboxId, idempotencyKey]);
	const request = Object.assign({}, input, { idempotencyKey });
	const fingerprint = await crypto.subtle.digest(
		"SHA-256",
		new TextEncoder().encode(JSON.stringify(request)),
	);
	const isDraft = "draftId" in input;
	return sendAuthorizedMail(
		database,
		sender,
		{
			mailboxId: input.mailboxId,
			idempotencyKey: scopedKey,
			fingerprint: encodeBase64(new Uint8Array(fingerprint)),
		},
		(transaction) =>
			isDraft
				? requireAgentMailbox(transaction, identity, input.mailboxId, input.mode, "draft")
				: requireAgentMailbox(transaction, identity, input.mailboxId, input.mode),
		async (transaction, mailbox, user) => {
			let message: MailToSend;

			if (isDraft) {
				const draft = await getOwnedAgentDraft(transaction, user, identity.connectionId, input);

				if (draft.version !== input.version) {
					throw new AppError("CONFLICT", "Draft changed. Save and review it before sending.");
				}

				message = await prepareDraftSend(transaction, mailbox, draft, input.mode);
			} else if ("replyToId" in input) {
				message = await prepareDirectReply(transaction, mailbox, input);
			} else {
				message = createDirectMessage(input);
			}

			await recordAuditEvent(transaction, user.id, mailbox.orgId, `agent.${input.mode}`, scopedKey);
			return message;
		},
	);
}

function createDirectMessage({
	mailboxId,
	to,
	cc,
	bcc,
	subject,
	text,
}: Pick<MailToSend, "mailboxId" | "to" | "cc" | "bcc" | "subject" | "text">): MailToSend {
	return {
		mailboxId,
		to,
		cc,
		bcc,
		subject,
		text,
		html: renderDraftText(text),
		attachmentIds: [],
		replyToMessageId: null,
	};
}

const replyColumns = "direction,message_id,thread_id,sender,reply_to,subject,to_json,cc_json";

async function prepareDirectReply(
	database: Executor,
	mailbox: Mailbox,
	input: { replyToId: string; mode: ReplyMode; text: string },
): Promise<MailToSend> {
	const parent = await findRecord(
		database,
		`SELECT ${replyColumns} FROM messages WHERE mailbox_id=? AND id=?`,
		[mailbox.id, input.replyToId],
	);
	const reply = buildReplyDetails(parent, mailbox.address, input.mode);
	const subject = reply.subject.replace(/[\r\n]+/g, " ");
	const replySubject = /^re:/i.test(subject) ? subject : `Re: ${subject}`;
	const message = createDirectMessage({
		mailboxId: mailbox.id,
		subject: replySubject.slice(0, 998),
		text: input.text,
		to: reply.to,
		cc: reply.cc,
		bcc: [],
	});
	return Object.assign(message, {
		replyToMessageId: reply.replyToMessageId,
		replyThreadId: reply.replyThreadId,
	});
}

async function prepareDraftSend(
	database: Executor,
	mailbox: Mailbox,
	draft: Draft,
	mode: SendMode,
): Promise<MailToSend> {
	const message = Object.assign({}, draft, { draftId: draft.id });
	const isReply = mode !== "send";

	if (Boolean(draft.replyToMessageId) !== isReply) {
		throw new AppError("VALIDATION", "Choose a send mode that matches the draft's reply status.");
	}

	if (!isReply) {
		return message;
	}

	const { rows } = await database.execute({
		sql: `SELECT ${replyColumns} FROM messages WHERE mailbox_id=? AND message_id=? LIMIT 2`,
		args: [mailbox.id, draft.replyToMessageId],
	});

	if (rows.length > 1) {
		throw new AppError(
			"VALIDATION",
			"The draft's reply target is ambiguous. Reply directly to a local message instead.",
		);
	}

	const reply = buildReplyDetails(rows[0], mailbox.address, mode);

	if (!matchesReplyRecipients(draft, reply)) {
		throw new AppError("VALIDATION", "The draft recipients do not match the selected reply mode.");
	}

	return Object.assign(message, { replyThreadId: reply.replyThreadId });
}

function matchesReplyRecipients(draft: Draft, reply: { to: string[]; cc: string[] }) {
	const expectedCc = new Set(reply.cc);
	const matchesTo = draft.to.length === 1 && draft.to[0] === reply.to[0];
	const matchesCc =
		draft.cc.length === expectedCc.size && draft.cc.every((address) => expectedCc.delete(address));
	return matchesTo && matchesCc && !draft.bcc.length;
}

function buildReplyDetails(parent: Row | undefined, mailboxAddress: string, mode: ReplyMode) {
	if (!parent || parent.direction !== "inbound") {
		throw new AppError("NOT_FOUND", "The received message was not found in this inbox.");
	}

	const replyToMessageId = readStringField(parent, "message_id");

	if (!replyToMessageId.trim() || /[\r\n]/.test(replyToMessageId)) {
		throw new AppError("VALIDATION", "The reply message has no valid Message-ID.");
	}

	const primaryRecipient = readStringField(parent, "reply_to") || readStringField(parent, "sender");
	const ownAddress = mailboxAddress.toLowerCase();

	if (!email.safeParse(primaryRecipient).success || primaryRecipient.toLowerCase() === ownAddress) {
		throw new AppError("VALIDATION", "The received message has no usable reply address.");
	}

	return {
		to: [primaryRecipient],
		cc: mode === "replyAll" ? collectReplyAllRecipients(parent, ownAddress, primaryRecipient) : [],
		subject: readStringField(parent, "subject"),
		replyToMessageId,
		replyThreadId: readStringField(parent, "thread_id"),
	};
}

function collectReplyAllRecipients(parent: Row, ownAddress: string, primaryRecipient: string) {
	const cc: string[] = [];
	const seen = new Set([ownAddress, primaryRecipient.toLowerCase()]);
	const visibleRecipients = parseJsonField<string[]>(parent, "to_json").concat(
		parseJsonField<string[]>(parent, "cc_json"),
	);

	for (const address of visibleRecipients) {
		const recipient = address.toLowerCase();

		if (!seen.has(recipient)) {
			seen.add(recipient);
			cc.push(address);
		}
	}

	return cc;
}
