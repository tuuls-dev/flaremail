import { AppError, type DraftInput, type User } from "@flaremail/contracts";
import { listMail, getDraft, writeDraft, readThreadText, type ThreadTextPage } from "../mail/index";
import {
	findRecord,
	readStringField,
	runInTransaction,
	type Database,
	type Executor,
} from "../../platform/database/client";
import { recordAuditEvent } from "../audit/index";
import { requireAgentMailbox, type AgentIdentity } from "./connections";

function buildMailboxUrl(
	origin: string,
	orgId: string,
	mailboxId: string,
	folder: string,
	threadId?: string,
) {
	const mailboxPath = `/orgs/${encodeURIComponent(orgId)}/mailboxes/${encodeURIComponent(mailboxId)}/${folder}`;
	const path = threadId ? `${mailboxPath}/${encodeURIComponent(threadId)}` : mailboxPath;
	return new URL(path, origin).href;
}

export async function searchAgentMail(
	database: Database,
	identity: AgentIdentity,
	origin: string,
	input: {
		mailboxId: string;
		search: string;
		folder: "all" | "inbox" | "sent" | "archive";
		offset: number;
	},
) {
	const { user, mailbox } = await requireAgentMailbox(database, identity, input.mailboxId, "read");
	const { items, total } = await listMail(database, user, input);
	const threads = items.map((item) => ({
		threadId: item.threadId,
		subject: item.subject.slice(0, 998),
		sender: item.sender.slice(0, 320),
		snippet: item.snippet.slice(0, 350),
		receivedAt: item.receivedAt,
		unread: item.unread,
		messageCount: item.count,
		url: buildMailboxUrl(origin, mailbox.orgId, mailbox.id, input.folder, item.threadId),
	}));
	const nextOffset = input.offset + threads.length;
	return {
		threads,
		nextOffset: threads.length && nextOffset < total && nextOffset <= 100_000 ? nextOffset : null,
	};
}

export async function readAgentThread(
	database: Database,
	identity: AgentIdentity,
	origin: string,
	input: ThreadTextPage,
) {
	const { user, mailbox } = await requireAgentMailbox(database, identity, input.mailboxId, "read");
	const page = await readThreadText(database, user, input);
	return Object.assign({}, page, {
		url: buildMailboxUrl(origin, mailbox.orgId, mailbox.id, "all", input.threadId),
	});
}

type AgentDraftContent = Pick<DraftInput, "mailboxId" | "to" | "cc" | "bcc" | "subject" | "text">;

export function renderDraftText(text: string) {
	const escaped = text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
	return `<p>${escaped.replace(/\r\n|\r|\n/g, "<br>")}</p>`;
}

export async function createAgentDraft(
	database: Database,
	identity: AgentIdentity,
	origin: string,
	input: AgentDraftContent & { replyToId?: string },
) {
	return runInTransaction(database, async (transaction) => {
		const { user, mailbox } = await requireAgentMailbox(
			transaction,
			identity,
			input.mailboxId,
			"draft",
		);
		let replyToMessageId = null;

		if (input.replyToId) {
			await requireAgentMailbox(transaction, identity, input.mailboxId, "read");
			const parent = await findRecord(
				transaction,
				"SELECT message_id FROM messages WHERE id=? AND mailbox_id=?",
				[input.replyToId, input.mailboxId],
			);

			if (!parent) {
				throw new AppError("NOT_FOUND", "The reply message was not found in this inbox.");
			}

			replyToMessageId = readStringField(parent, "message_id");

			if (!replyToMessageId || /[\r\n]/.test(replyToMessageId)) {
				throw new AppError("VALIDATION", "The reply message has no valid Message-ID.");
			}
		}

		const draftId = crypto.randomUUID();
		const draft = Object.assign({}, input, {
			id: draftId,
			version: 0,
			html: renderDraftText(input.text),
			replyToMessageId,
			attachmentIds: [],
		});
		await writeDraft(transaction, user, draft);
		await transaction.execute({
			sql: "INSERT INTO agent_drafts (draft_id,connection_id) VALUES (?,?)",
			args: [draftId, identity.connectionId],
		});
		await recordAuditEvent(transaction, user.id, mailbox.orgId, "agent.draft_create", draftId);
		return {
			draftId,
			version: 1,
			status: "draft",
			url: buildMailboxUrl(origin, mailbox.orgId, mailbox.id, "drafts"),
		};
	});
}

export async function updateAgentDraft(
	database: Database,
	identity: AgentIdentity,
	origin: string,
	input: AgentDraftContent & { draftId: string; version: number },
) {
	return runInTransaction(database, async (transaction) => {
		const {
			user,
			mailbox,
			draft: previous,
		} = await requireAgentDraft(transaction, identity, input);
		const html = previous.text === input.text ? previous.html : renderDraftText(input.text);
		const draft = Object.assign({}, previous, input, { html });
		await writeDraft(transaction, user, draft);
		await recordAuditEvent(
			transaction,
			user.id,
			mailbox.orgId,
			"agent.draft_update",
			input.draftId,
		);
		return {
			draftId: input.draftId,
			version: input.version + 1,
			status: "draft",
			url: buildMailboxUrl(origin, mailbox.orgId, mailbox.id, "drafts"),
		};
	});
}

export async function requireAgentDraft(
	database: Executor,
	identity: AgentIdentity,
	input: { mailboxId: string; draftId: string },
) {
	const { user, mailbox } = await requireAgentMailbox(database, identity, input.mailboxId, "draft");
	const draft = await getOwnedAgentDraft(database, user, identity.connectionId, input);
	return { user, mailbox, draft };
}

export async function getOwnedAgentDraft(
	database: Executor,
	user: User,
	connectionId: string,
	input: { mailboxId: string; draftId: string },
) {
	const owned = await findRecord(
		database,
		"SELECT draft_id FROM agent_drafts WHERE draft_id=? AND connection_id=?",
		[input.draftId, connectionId],
	);

	if (!owned) {
		throw new AppError("NOT_FOUND", "This connection did not create that draft.");
	}

	return getDraft(database, user, { mailboxId: input.mailboxId, id: input.draftId });
}
