import { expect, it } from "bun:test";
import { Buffer } from "node:buffer";
import type { OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import {
	CHUNK_SIZE,
	type AgentGrantInput,
	type Attachment,
	type Result,
} from "@flaremail/contracts";
import { createAgentConnection } from "../../src/modules/agents/index";
import { createMailbox, setGrant } from "../../src/modules/mailboxes/index";
import { getDraft, ingestEmail, readThread, saveDraft } from "../../src/modules/mail/index";
import type { OutgoingEmail } from "../../src/platform/email/sender";
import { handleAgentTools } from "../../src/transport/mcp/tools";
import { createTestFixture, createTestMailbox } from "./helpers";

const endpoint = "http://mail.test/mcp";
const client = { id: "mcp-test-client", name: "Test client", host: "client.test" };

type DraftReference = { draftId: string; version: number };

interface TestMcpResult<Content> {
	tools: { name: string }[];
	isError?: boolean;
	structuredContent: Content;
}

function createToolSession(
	fixture: Awaited<ReturnType<typeof createTestFixture>>,
	connectionId: string,
) {
	const context = {
		props: { connectionId },
		auth: {
			scope: ["flaremail:connect"],
			userId: fixture.admin!.id,
			clientId: client.id,
			token: "test-token",
			audience: endpoint,
		},
	} as OAuthResourceContext<unknown>;

	return async function invokeMcp<Content = DraftReference & { inboxes: unknown[] }>(
		method: string,
		params?: Record<string, unknown>,
	) {
		const request = new Request(endpoint, {
			method: "POST",
			headers: {
				Accept: "application/json, text/event-stream",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		const response = await handleAgentTools(request, fixture.database, context, fixture.sender);

		if (!response.ok) {
			return { status: response.status };
		}

		const body = (await response.json()) as { result: TestMcpResult<Content> };
		return { status: response.status, result: body.result };
	};
}

it("scopes inbox tools, protects draft ownership and versions, and applies revocation", async () => {
	const fixture = await createTestFixture();
	const { mailbox, organization, domain } = await createTestMailbox(fixture);
	const unselected = await createMailbox(fixture.database, fixture.admin, {
		orgId: organization.id,
		domainId: domain.id,
		localPart: "unselected",
		name: "Unselected inbox",
	});
	await setGrant(
		fixture.database,
		fixture.admin,
		{ mailboxId: unselected.id, userId: fixture.admin!.id },
		false,
	);
	const connectionId = "test-connection";
	await createAgentConnection(
		fixture.database,
		fixture.admin!,
		client,
		[
			{
				mailboxId: mailbox.id,
				read: true,
				draft: true,
			},
		],
		connectionId,
	);
	const invokeMcp = createToolSession(fixture, connectionId);
	const tools = await invokeMcp("tools/list");
	expect(tools.result?.tools.map((tool) => tool.name)).toEqual([
		"listInboxes",
		"searchMail",
		"readThread",
		"createDraft",
		"updateDraft",
		"listMessageAttachments",
		"readAttachmentChunk",
		"beginDraftAttachment",
		"uploadDraftAttachmentChunk",
		"finishDraftAttachment",
		"copyAttachmentToDraft",
		"sendMail",
		"replyToMessage",
		"replyAllToMessage",
		"sendDraft",
	]);
	const listed = await invokeMcp("tools/call", { name: "listInboxes", arguments: {} });
	expect(listed.result?.structuredContent.inboxes).toEqual([
		{
			mailboxId: mailbox.id,
			name: mailbox.name,
			address: mailbox.address,
			read: true,
			draft: true,
			send: false,
			reply: false,
			replyAll: false,
		},
	]);
	const otherInbox = await invokeMcp("tools/call", {
		name: "searchMail",
		arguments: { mailboxId: unselected.id },
	});
	expect(otherInbox.result?.isError).toBe(true);
	const draftInput = {
		mailboxId: mailbox.id,
		to: ["reader@example.com"],
		cc: [],
		bcc: [],
		subject: "A sample reply",
		text: "Literal <b>text</b>",
	};
	const created = await invokeMcp("tools/call", { name: "createDraft", arguments: draftInput });
	const { draftId, version } = created.result!.structuredContent;
	const saved = await getDraft(fixture.database, fixture.admin, {
		mailboxId: mailbox.id,
		id: draftId,
	});
	expect(saved.html).toContain("&lt;b&gt;text&lt;/b&gt;");
	expect(saved.text).toBe(draftInput.text);
	const privateDraft = Object.assign({}, draftInput, {
		id: "private-draft",
		version: 0,
		html: "",
		replyToMessageId: null,
		attachmentIds: [],
	});
	await saveDraft(fixture.database, fixture.admin, privateDraft);
	const privateUpdate = await invokeMcp("tools/call", {
		name: "updateDraft",
		arguments: Object.assign({}, draftInput, { draftId: privateDraft.id, version: 1 }),
	});
	expect(privateUpdate.result?.isError).toBe(true);
	const revised = Object.assign({}, draftInput, { draftId, version, text: "Revised reply" });
	const updated = await invokeMcp("tools/call", { name: "updateDraft", arguments: revised });
	expect(updated.result?.structuredContent.version).toBe(2);
	const stale = await invokeMcp("tools/call", { name: "updateDraft", arguments: revised });
	expect(stale.result?.isError).toBe(true);
	const reduced = await fixture.invokeRpc("agents.reduceGrant", {
		connectionId,
		grant: { mailboxId: mailbox.id, read: true, draft: false },
	});
	expect(reduced.body.error).toBeUndefined();
	const newDraft = await invokeMcp("tools/call", { name: "createDraft", arguments: draftInput });
	expect(newDraft.result?.isError).toBe(true);
	const expanded = await fixture.invokeRpc("agents.reduceGrant", {
		connectionId,
		grant: { mailboxId: mailbox.id, read: true, draft: true },
	});
	expect(expanded.body.error?.data).toEqual({ kind: "FORBIDDEN" });
	await setGrant(
		fixture.database,
		fixture.admin,
		{ mailboxId: mailbox.id, userId: fixture.admin!.id },
		true,
	);
	const lostInbox = await invokeMcp("tools/call", {
		name: "searchMail",
		arguments: { mailboxId: mailbox.id },
	});
	expect(lostInbox.result?.isError).toBe(true);
	const revoked = await fixture.invokeRpc("agents.revoke", { connectionId });
	expect(revoked.body.error).toBeUndefined();
	expect((await invokeMcp("tools/list")).status).toBe(401);
});

type Fixture = Awaited<ReturnType<typeof createTestFixture>>;
type AttachmentPage = { attachments: Attachment[]; nextOffset: number | null };
type AttachmentChunk = { base64: string; nextIndex: number | null };
type UploadReference = { uploadId: string; chunkSize: number };
type SavedAttachment = DraftReference & { attachment: Attachment };

const draftContent = { to: ["reader@example.com"], subject: "Files", text: "See attached." };
type SendOutcome = Result<"mail.send">;

async function createToolCaller(
	fixture: Fixture,
	mailboxId: string,
	permissions: Omit<AgentGrantInput, "mailboxId"> = { read: true, draft: true },
) {
	const connectionId = crypto.randomUUID();
	const grant = Object.assign({ mailboxId }, permissions);
	await createAgentConnection(fixture.database, fixture.admin!, client, [grant], connectionId);
	const invokeMcp = createToolSession(fixture, connectionId);

	async function callTool<Content>(name: string, input: Record<string, unknown> = {}) {
		const args = Object.assign({ mailboxId }, input);
		const { status, result } = await invokeMcp<Content>("tools/call", { name, arguments: args });
		expect(status).toBe(200);
		expect(result).toBeDefined();
		return result!;
	}

	return { callTool, connectionId };
}

async function deliverReplyTarget(fixture: Fixture, address: string) {
	const messageId = `<${crypto.randomUUID()}@example.net>`;
	const source = [
		"From: sender@example.net",
		"Reply-To: replies@example.net",
		`To: ${address}, visible@example.net`,
		"CC: VISIBLE@example.net, copied@example.net, replies@example.net",
		"BCC: hidden@example.net",
		"Subject: Thread subject",
		`Message-ID: ${messageId}`,
		"",
		"Incoming message.",
	].join("\r\n");
	const { id } = await ingestEmail(fixture.database, new TextEncoder().encode(source), {
		from: "sender@example.net",
		to: address,
	});
	return { id, messageId };
}

it("enforces independent send, reply, and reply-all grants and threads replies without reading mail", async () => {
	const delivered: OutgoingEmail[] = [];
	const fixture = await createTestFixture({
		async send(message) {
			delivered.push(message);
			return { messageId: `<sent-${delivered.length}@example.net>` };
		},
	});
	const { mailbox, organization, domain } = await createTestMailbox(fixture);
	const otherMailbox = await createMailbox(fixture.database, fixture.admin, {
		orgId: organization.id,
		domainId: domain.id,
		localPart: "private",
		name: "Other inbox",
	});
	const parent = await deliverReplyTarget(fixture, mailbox.address);
	const otherParent = await deliverReplyTarget(fixture, otherMailbox.address);
	const sendOnly = await createToolCaller(fixture, mailbox.id, {
		read: false,
		draft: false,
		send: true,
	});
	const replyOnly = await createToolCaller(fixture, mailbox.id, {
		read: false,
		draft: false,
		reply: true,
	});
	const replyAllOnly = await createToolCaller(fixture, mailbox.id, {
		read: false,
		draft: false,
		replyAll: true,
	});
	const send = Object.assign({}, draftContent, { idempotencyKey: crypto.randomUUID() });
	const reply = { replyToId: parent.id, text: "<Reply>", idempotencyKey: crypto.randomUUID() };
	const replyAll = Object.assign({}, reply, { idempotencyKey: crypto.randomUUID() });

	expect((await sendOnly.callTool("replyToMessage", reply)).isError).toBe(true);
	expect((await sendOnly.callTool("replyAllToMessage", replyAll)).isError).toBe(true);
	expect((await replyOnly.callTool("sendMail", send)).isError).toBe(true);
	expect((await replyOnly.callTool("replyAllToMessage", replyAll)).isError).toBe(true);
	expect((await replyAllOnly.callTool("sendMail", send)).isError).toBe(true);
	expect((await replyAllOnly.callTool("replyToMessage", reply)).isError).toBe(true);
	expect((await replyOnly.callTool("readThread", { threadId: parent.id })).isError).toBe(true);
	const outsideInbox = Object.assign({}, reply, { replyToId: otherParent.id });
	expect((await replyOnly.callTool("replyToMessage", outsideInbox)).isError).toBe(true);
	const override = Object.assign({}, reply, { to: ["override@example.net"] });
	expect((await replyOnly.callTool("replyToMessage", override)).isError).toBe(true);
	expect(delivered).toHaveLength(0);

	expect((await sendOnly.callTool<SendOutcome>("sendMail", send)).structuredContent.status).toBe(
		"sent",
	);
	expect(
		(await replyOnly.callTool<SendOutcome>("replyToMessage", reply)).structuredContent.status,
	).toBe("sent");
	expect(
		(await replyAllOnly.callTool<SendOutcome>("replyAllToMessage", replyAll)).structuredContent
			.status,
	).toBe("sent");
	const headers = { "In-Reply-To": parent.messageId, References: parent.messageId };
	expect(delivered).toMatchObject([
		{ from: mailbox.address, to: draftContent.to, headers: {} },
		{
			to: ["replies@example.net"],
			cc: [],
			bcc: [],
			subject: "Re: Thread subject",
			html: "<p>&lt;Reply&gt;</p>",
			headers,
		},
		{
			to: ["replies@example.net"],
			cc: ["visible@example.net", "copied@example.net"],
			bcc: [],
			headers,
		},
	]);
	const { rows } = await fixture.database.execute({
		sql: "SELECT direction, folder, unread FROM messages WHERE thread_id=? ORDER BY direction",
		args: [parent.id],
	});
	expect(rows.map(({ direction, folder, unread }) => [direction, folder, unread])).toEqual([
		["inbound", "inbox", 1],
		["outbound", "sent", 0],
		["outbound", "sent", 0],
	]);
});

it("removes outbound grants independently and cannot add them without reconnecting", async () => {
	const fixture = await createTestFixture();
	const { mailbox } = await createTestMailbox(fixture);
	const parent = await deliverReplyTarget(fixture, mailbox.address);
	const { callTool, connectionId } = await createToolCaller(fixture, mailbox.id, {
		read: false,
		draft: false,
		send: true,
		reply: true,
		replyAll: true,
	});
	const readDraft = { mailboxId: mailbox.id, read: false, draft: false };
	const removed = await fixture.invokeRpc("agents.reduceGrant", {
		connectionId,
		grant: Object.assign({}, readDraft, { reply: false }),
	});
	expect(removed.body.error).toBeUndefined();
	const expected = { read: false, draft: false, send: true, reply: false, replyAll: true };
	const listed = await callTool<{ inboxes: unknown[] }>("listInboxes");
	expect(listed.structuredContent.inboxes[0]).toMatchObject(expected);
	const settings = await fixture.invokeRpc("agents.list", {}, { endpoint: "queries" });
	expect(settings.body.result).toMatchObject({ connections: [{ mailboxes: [expected] }] });

	const reply = { replyToId: parent.id, text: "Reply", idempotencyKey: crypto.randomUUID() };
	expect((await callTool("replyToMessage", reply)).isError).toBe(true);
	expect((await callTool<SendOutcome>("replyAllToMessage", reply)).structuredContent.status).toBe(
		"sent",
	);
	const restored = await fixture.invokeRpc("agents.reduceGrant", {
		connectionId,
		grant: Object.assign({}, readDraft, { reply: true }),
	});
	expect(restored.body.error?.data).toEqual({ kind: "FORBIDDEN" });
});

it("sends owned, versioned drafts with attachments and returns the same outcome after deletion", async () => {
	const delivered: OutgoingEmail[] = [];
	const fixture = await createTestFixture({
		async send(message) {
			delivered.push(message);
			return { messageId: "<saved-draft@example.net>" };
		},
	});
	const { mailbox } = await createTestMailbox(fixture);
	const owner = await createToolCaller(fixture, mailbox.id, {
		read: false,
		draft: true,
		send: true,
	});
	const other = await createToolCaller(fixture, mailbox.id, {
		read: false,
		draft: true,
		send: true,
	});
	const draftOnly = await createToolCaller(fixture, mailbox.id, { read: false, draft: true });
	const created = await owner.callTool<DraftReference>("createDraft", draftContent);
	const draft = created.structuredContent;
	const { structuredContent: upload } = await owner.callTool<UploadReference>(
		"beginDraftAttachment",
		{
			draftId: draft.draftId,
			filename: "hello.txt",
			size: 3,
		},
	);
	const attachment = { draftId: draft.draftId, uploadId: upload.uploadId };
	await owner.callTool(
		"uploadDraftAttachmentChunk",
		Object.assign({}, attachment, { base64: "YWJj", index: 0 }),
	);
	const { structuredContent: saved } = await owner.callTool<SavedAttachment>(
		"finishDraftAttachment",
		Object.assign({}, attachment, { version: draft.version }),
	);
	const request = {
		draftId: draft.draftId,
		version: saved.version,
		mode: "send",
		idempotencyKey: crypto.randomUUID(),
	};
	const draftWithoutSend = await draftOnly.callTool<DraftReference>("createDraft", draftContent);
	const unpermitted = Object.assign({}, request, {
		draftId: draftWithoutSend.structuredContent.draftId,
		version: 1,
	});

	expect((await draftOnly.callTool("sendDraft", unpermitted)).isError).toBe(true);
	expect((await other.callTool("sendDraft", request)).isError).toBe(true);
	expect(
		(await owner.callTool("sendDraft", Object.assign({}, request, { version: draft.version })))
			.isError,
	).toBe(true);
	expect(delivered).toHaveLength(0);

	const sent = await owner.callTool<SendOutcome>("sendDraft", request);
	expect(sent.structuredContent.status).toBe("sent");
	expect((await owner.callTool<SendOutcome>("sendDraft", request)).structuredContent).toEqual(
		sent.structuredContent,
	);
	expect(delivered).toHaveLength(1);
	expect(delivered[0].attachments).toMatchObject([{ filename: "hello.txt", content: "YWJj" }]);
	await expect(
		getDraft(fixture.database, fixture.admin, { mailboxId: mailbox.id, id: draft.draftId }),
	).rejects.toThrow("Draft not found");

	const later = await owner.callTool<DraftReference>("createDraft", draftContent);
	await fixture.invokeRpc("agents.reduceGrant", {
		connectionId: owner.connectionId,
		grant: { mailboxId: mailbox.id, read: false, draft: false },
	});
	const withoutDraft = Object.assign({}, request, {
		draftId: later.structuredContent.draftId,
		version: 1,
		idempotencyKey: crypto.randomUUID(),
	});
	expect((await owner.callTool("sendDraft", withoutDraft)).isError).toBe(true);
	expect((await owner.callTool("sendDraft", request)).isError).toBe(true);
});

it("requires matching reply permissions and original recipients when delivering threaded drafts", async () => {
	const fixture = await createTestFixture();
	const { mailbox } = await createTestMailbox(fixture);
	const parent = await deliverReplyTarget(fixture, mailbox.address);
	const { callTool } = await createToolCaller(fixture, mailbox.id, {
		read: true,
		draft: true,
		send: true,
		replyAll: true,
	});
	const content = Object.assign({}, draftContent, {
		to: ["replies@example.net"],
		replyToId: parent.id,
	});
	const { structuredContent: replyDraft } = await callTool<DraftReference>("createDraft", content);
	const request = {
		draftId: replyDraft.draftId,
		version: replyDraft.version,
		idempotencyKey: crypto.randomUUID(),
	};
	expect((await callTool("sendDraft", Object.assign({}, request, { mode: "send" }))).isError).toBe(
		true,
	);
	expect((await callTool("sendDraft", Object.assign({}, request, { mode: "reply" }))).isError).toBe(
		true,
	);
	expect(
		(await callTool("sendDraft", Object.assign({}, request, { mode: "replyAll" }))).isError,
	).toBe(true);
	const wrongRecipients = Object.assign({}, content, replyDraft, {
		bcc: ["hidden@example.net"],
		cc: ["visible@example.net", "copied@example.net"],
	});
	const { structuredContent: edited } = await callTool<DraftReference>(
		"updateDraft",
		wrongRecipients,
	);
	const invalid = Object.assign({}, request, { version: edited.version, mode: "replyAll" });
	expect((await callTool("sendDraft", invalid)).isError).toBe(true);
	const { structuredContent: fixed } = await callTool<DraftReference>(
		"updateDraft",
		Object.assign({}, content, edited, { cc: ["visible@example.net", "copied@example.net"] }),
	);
	const result = await callTool<SendOutcome>(
		"sendDraft",
		Object.assign({}, request, { version: fixed.version, mode: "replyAll" }),
	);
	expect(result.structuredContent).toMatchObject({ status: "sent" });
	const { rows } = await fixture.database.execute({
		sql: "SELECT thread_id,in_reply_to FROM messages WHERE mailbox_id=? AND direction='outbound'",
		args: [mailbox.id],
	});
	expect(rows[0]).toMatchObject({ thread_id: parent.id, in_reply_to: parent.messageId });
});

it("replays pending, sent, rejected, and uncertain delivery outcomes without sending twice", async () => {
	let notifyStarted!: () => void;
	const started = new Promise<void>((resolve) => {
		notifyStarted = resolve;
	});
	let releaseSend!: () => void;
	const waitForRelease = new Promise<void>((resolve) => {
		releaseSend = resolve;
	});
	const attempts: string[] = [];
	const fixture = await createTestFixture({
		async send(message) {
			attempts.push(message.subject);

			if (message.subject === "Rejected") {
				throw Object.assign(new Error("Rejected by provider"), { code: "E_VALIDATION_ERROR" });
			}

			if (message.subject === "Uncertain") {
				throw new Error("Connection lost");
			}

			notifyStarted();
			await waitForRelease;
			return { messageId: "<unique-delivery@example.net>" };
		},
	});
	const { mailbox } = await createTestMailbox(fixture);
	const { callTool } = await createToolCaller(fixture, mailbox.id, {
		read: false,
		draft: false,
		send: true,
	});
	const request = Object.assign({}, draftContent, { idempotencyKey: crypto.randomUUID() });
	const first = callTool<SendOutcome>("sendMail", request);

	try {
		await Promise.race([started, first]);
		const pending = await callTool<SendOutcome>("sendMail", request);
		expect(pending.structuredContent.status).toBe("pending");
		const conflict = await callTool("sendMail", Object.assign({}, request, { text: "Changed" }));
		expect(conflict.isError).toBe(true);
		expect(attempts).toEqual([draftContent.subject]);
	} finally {
		releaseSend();
	}

	const completed = (await first).structuredContent;
	expect(completed.status).toBe("sent");
	expect((await callTool<SendOutcome>("sendMail", request)).structuredContent).toEqual(completed);
	const rejected = Object.assign({}, request, {
		subject: "Rejected",
		idempotencyKey: crypto.randomUUID(),
	});
	const failed = await callTool<SendOutcome>("sendMail", rejected);
	expect(failed.structuredContent.status).toBe("failed");
	expect((await callTool<SendOutcome>("sendMail", rejected)).structuredContent).toEqual(
		failed.structuredContent,
	);
	const uncertain = Object.assign({}, request, {
		subject: "Uncertain",
		idempotencyKey: crypto.randomUUID(),
	});
	const unknown = await callTool<SendOutcome>("sendMail", uncertain);
	expect(unknown.structuredContent.status).toBe("unknown");
	expect((await callTool<SendOutcome>("sendMail", uncertain)).structuredContent).toEqual(
		unknown.structuredContent,
	);
	expect(attempts).toEqual([draftContent.subject, "Rejected", "Uncertain"]);
});

async function deliverAttachmentMessage(
	fixture: Fixture,
	address: string,
	files: Record<string, Uint8Array>,
) {
	const sender = "sender@example.net";
	const fileParts = Object.entries(files).flatMap(([name, bytes]) => {
		const base64 = Buffer.from(bytes).toString("base64");
		const lines = base64.match(/.{1,76}/g) ?? [""];
		const headers = [
			"--files",
			"Content-Type: application/octet-stream",
			`Content-Disposition: attachment; filename="${name}"`,
			"Content-Transfer-Encoding: base64",
			"",
		];
		return headers.concat(lines);
	});
	const messageId = crypto.randomUUID();
	const mime = [
		`From: ${sender}`,
		`To: ${address}`,
		"Subject: Files",
		`Message-ID: <${messageId}@example.net>`,
		"MIME-Version: 1.0",
		'Content-Type: multipart/mixed; boundary="files"',
		"",
		"--files",
		"Content-Type: text/plain",
		"",
		"See attached.",
		...fileParts,
		"--files--",
	].join("\r\n");
	const result = await ingestEmail(fixture.database, new TextEncoder().encode(mime), {
		from: sender,
		to: address,
	});
	return result.id;
}

async function readWebmailChunk(
	fixture: Fixture,
	mailboxId: string,
	blobId: string,
	index: number,
) {
	const { body } = await fixture.invokeRpc(
		"attachments.chunk",
		{ mailboxId, blobId, index },
		{ endpoint: "queries" },
	);
	expect(body.error).toBeUndefined();
	return (body.result as Result<"attachments.chunk">).bytes;
}

it("lists message attachments and reconstructs file bytes without exposing raw mail or marking mail read", async () => {
	const fixture = await createTestFixture();
	const { mailbox } = await createTestMailbox(fixture);
	const { callTool } = await createToolCaller(fixture, mailbox.id, { read: true, draft: false });
	const fileSize = CHUNK_SIZE + 19;
	const fileBytes = Uint8Array.from({ length: fileSize }, (_, index) => index % 251);
	const emptyFiles = Array.from(
		{ length: 32 },
		(_, index) => [`empty-${index}.bin`, new Uint8Array()] as const,
	);
	const files = Object.assign({ "report.bin": fileBytes }, Object.fromEntries(emptyFiles));
	const messageId = await deliverAttachmentMessage(fixture, mailbox.address, files);
	const thread = await callTool<{ messages: { id: string; attachmentCount: number }[] }>(
		"readThread",
		{
			threadId: messageId,
		},
	);
	expect(thread.structuredContent.messages[0]).toMatchObject({
		id: messageId,
		attachmentCount: 33,
	});
	const listed = await callTool<AttachmentPage>("listMessageAttachments", { messageId });
	const firstPage = listed.structuredContent;
	expect(firstPage.attachments).toHaveLength(32);
	expect(firstPage.nextOffset).toBe(32);
	const continued = await callTool<AttachmentPage>("listMessageAttachments", {
		messageId,
		offset: firstPage.nextOffset,
	});
	const lastPage = continued.structuredContent;
	expect(lastPage.attachments).toHaveLength(1);
	expect(lastPage.nextOffset).toBeNull();
	const attachments = firstPage.attachments.concat(lastPage.attachments);
	expect(new Set(attachments.map((file) => file.id)).size).toBe(33);

	const file = attachments.find((file) => file.filename === "report.bin")!;
	expect(file).toMatchObject({ size: fileBytes.length, contentType: "application/octet-stream" });
	const selection = { messageId, attachmentId: file.id };
	const first = await callTool<AttachmentChunk>(
		"readAttachmentChunk",
		Object.assign({ index: 0 }, selection),
	);
	expect(first.structuredContent.nextIndex).toBe(1);
	const last = await callTool<AttachmentChunk>(
		"readAttachmentChunk",
		Object.assign({ index: 1 }, selection),
	);
	expect(last.structuredContent.nextIndex).toBeNull();
	const chunks = [first, last].map(({ structuredContent }) =>
		Buffer.from(structuredContent.base64, "base64"),
	);
	expect(Buffer.concat(chunks).equals(Buffer.from(fileBytes))).toBe(true);
	expect(
		(await callTool("readAttachmentChunk", Object.assign({ index: 2 }, selection))).isError,
	).toBe(true);

	const emptyFile = attachments.find((file) => file.size === 0)!;
	const empty = await callTool<AttachmentChunk>("readAttachmentChunk", {
		messageId,
		attachmentId: emptyFile.id,
		index: 0,
	});
	expect(empty.structuredContent).toMatchObject({ base64: "", nextIndex: null });

	const webmailThread = await readThread(fixture.database, fixture.admin, {
		mailboxId: mailbox.id,
		threadId: messageId,
	});
	const raw = await callTool("readAttachmentChunk", {
		messageId,
		attachmentId: webmailThread[0].rawBlobId,
		index: 0,
	});
	expect(raw.isError).toBe(true);
	const search = await callTool<{ threads: { unread: boolean }[] }>("searchMail");
	expect(search.structuredContent.threads[0].unread).toBe(true);
});

it("stages uploads and saves only complete, versioned attachments readable by webmail", async () => {
	const fixture = await createTestFixture();
	const { mailbox } = await createTestMailbox(fixture);
	const { callTool } = await createToolCaller(fixture, mailbox.id, { read: false, draft: true });
	const created = await callTool<DraftReference>("createDraft", draftContent);
	const draft = created.structuredContent;
	const draftId = draft.draftId;
	const fileSize = CHUNK_SIZE + 2;
	const started = await callTool<UploadReference>("beginDraftAttachment", {
		draftId,
		filename: "local.bin",
		size: fileSize,
	});
	expect(started.structuredContent.chunkSize).toBe(CHUNK_SIZE);
	const upload = { draftId, uploadId: started.structuredContent.uploadId };
	const finalization = Object.assign({}, upload, { version: draft.version });
	const contents = Buffer.alloc(CHUNK_SIZE, 187);
	const firstChunk = Object.assign({}, upload, { index: 0, base64: contents.toString("base64") });
	const lastChunk = Object.assign({}, upload, { index: 1, base64: "AQI=" });
	const malformed = await callTool(
		"uploadDraftAttachmentChunk",
		Object.assign({}, firstChunk, { base64: "!" }),
	);
	expect(malformed.isError).toBe(true);
	const tooShort = await callTool(
		"uploadDraftAttachmentChunk",
		Object.assign({}, firstChunk, { base64: "AQI=" }),
	);
	expect(tooShort.isError).toBe(true);
	const first = await callTool<{ ok: boolean }>("uploadDraftAttachmentChunk", firstChunk);
	expect(first.structuredContent.ok).toBe(true);
	const retried = await callTool<{ ok: boolean }>("uploadDraftAttachmentChunk", firstChunk);
	expect(retried.structuredContent.ok).toBe(true);
	expect((await callTool("finishDraftAttachment", finalization)).isError).toBe(true);
	const staged = await getDraft(fixture.database, fixture.admin, {
		mailboxId: mailbox.id,
		id: draftId,
	});
	expect(staged.attachmentIds).toEqual([]);
	expect(staged.version).toBe(draft.version);
	expect(staged.text).toBe(draftContent.text);

	const last = await callTool<{ ok: boolean }>("uploadDraftAttachmentChunk", lastChunk);
	expect(last.structuredContent.ok).toBe(true);
	const revised = await callTool<DraftReference>(
		"updateDraft",
		Object.assign({}, draftContent, draft, { text: "Revised." }),
	);
	expect((await callTool("finishDraftAttachment", finalization)).isError).toBe(true);
	const completed = await callTool<SavedAttachment>(
		"finishDraftAttachment",
		Object.assign({}, finalization, {
			version: revised.structuredContent.version,
		}),
	);
	const saved = completed.structuredContent;
	expect(saved.version).toBe(3);
	expect(saved.attachment).toMatchObject({ filename: "local.bin", size: fileSize });
	expect((await callTool("uploadDraftAttachmentChunk", lastChunk)).isError).toBe(true);
	expect((await callTool("finishDraftAttachment", finalization)).isError).toBe(true);

	const storedFirst = await readWebmailChunk(fixture, mailbox.id, saved.attachment.id, 0);
	const storedLast = await readWebmailChunk(fixture, mailbox.id, saved.attachment.id, 1);
	expect(Buffer.from(storedFirst).equals(contents)).toBe(true);
	expect(storedLast).toEqual(new Uint8Array([1, 2]));

	const empty = await callTool<UploadReference>("beginDraftAttachment", {
		draftId,
		filename: "empty.txt",
		size: 0,
	});
	const completedEmpty = await callTool<SavedAttachment>("finishDraftAttachment", {
		draftId,
		uploadId: empty.structuredContent.uploadId,
		version: saved.version,
	});
	const savedEmpty = completedEmpty.structuredContent;
	expect(savedEmpty.attachment.size).toBe(0);
	const edited = await callTool<DraftReference>(
		"updateDraft",
		Object.assign({}, draftContent, { draftId, version: savedEmpty.version }),
	);
	const webmailDraft = await fixture.invokeRpc(
		"drafts.get",
		{ mailboxId: mailbox.id, id: draftId },
		{ endpoint: "queries" },
	);
	expect(webmailDraft.body.result).toMatchObject({
		version: edited.structuredContent.version,
		attachmentIds: [saved.attachment.id, savedEmpty.attachment.id],
	});
});

it("copies files atomically and enforces mailbox grants, draft ownership, and revocation", async () => {
	const fixture = await createTestFixture();
	const { mailbox, organization, domain } = await createTestMailbox(fixture);
	const otherMailbox = await createMailbox(fixture.database, fixture.admin, {
		orgId: organization.id,
		domainId: domain.id,
		localPart: "other",
		name: "Other inbox",
	});
	await setGrant(
		fixture.database,
		fixture.admin,
		{ mailboxId: otherMailbox.id, userId: fixture.admin!.id },
		false,
	);
	const files = { "report.bin": new Uint8Array([255, 0, 13]) };
	const messageId = await deliverAttachmentMessage(fixture, mailbox.address, files);
	const otherMessageId = await deliverAttachmentMessage(fixture, otherMailbox.address, files);
	const { callTool, connectionId } = await createToolCaller(fixture, mailbox.id);
	const reader = await createToolCaller(fixture, mailbox.id, { read: true, draft: false });
	const drafter = await createToolCaller(fixture, mailbox.id, { read: false, draft: true });
	const created = await callTool<DraftReference>("createDraft", draftContent);
	const draft = created.structuredContent;
	const otherDraft = await drafter.callTool<DraftReference>("createDraft", draftContent);
	const page = await callTool<AttachmentPage>("listMessageAttachments", { messageId });
	const source = page.structuredContent.attachments[0];
	const copyInput = Object.assign({}, draft, { messageId, attachmentId: source.id });
	expect((await reader.callTool("copyAttachmentToDraft", copyInput)).isError).toBe(true);
	expect(
		(
			await reader.callTool("beginDraftAttachment", {
				draftId: draft.draftId,
				filename: "new.bin",
				size: 0,
			})
		).isError,
	).toBe(true);
	const otherDraftCopy = Object.assign({}, copyInput, otherDraft.structuredContent);
	expect((await drafter.callTool("copyAttachmentToDraft", otherDraftCopy)).isError).toBe(true);
	expect((await callTool("copyAttachmentToDraft", otherDraftCopy)).isError).toBe(true);
	expect(
		(
			await drafter.callTool("readAttachmentChunk", {
				messageId,
				attachmentId: source.id,
				index: 0,
			})
		).isError,
	).toBe(true);
	expect(
		(
			await callTool("listMessageAttachments", {
				mailboxId: otherMailbox.id,
				messageId: otherMessageId,
			})
		).isError,
	).toBe(true);
	expect(
		(
			await callTool(
				"copyAttachmentToDraft",
				Object.assign({}, copyInput, { messageId: otherMessageId }),
			)
		).isError,
	).toBe(true);

	const result = await callTool<SavedAttachment>("copyAttachmentToDraft", copyInput);
	const copy = result.structuredContent;
	expect(copy.version).toBe(2);
	expect(copy.attachment.id).not.toBe(source.id);
	expect((await callTool("copyAttachmentToDraft", copyInput)).isError).toBe(true);
	expect(await readWebmailChunk(fixture, mailbox.id, copy.attachment.id, 0)).toEqual(
		files["report.bin"],
	);
	const webmailDraft = await getDraft(fixture.database, fixture.admin, {
		mailboxId: mailbox.id,
		id: draft.draftId,
	});
	expect(webmailDraft.attachmentIds).toEqual([copy.attachment.id]);

	const browserUpload = await fixture.invokeRpc("attachments.begin", {
		mailboxId: mailbox.id,
		draftId: draft.draftId,
		filename: "webmail.txt",
		contentType: "text/plain",
		size: 0,
	});
	expect(browserUpload.body.error).toBeUndefined();
	const browserAttachment = browserUpload.body.result as Attachment;
	const latestDraft = { draftId: draft.draftId, version: copy.version };
	const browserFinish = Object.assign({}, latestDraft, { uploadId: browserAttachment.id });
	expect((await callTool("finishDraftAttachment", browserFinish)).isError).toBe(true);

	const pending = await callTool<UploadReference>("beginDraftAttachment", {
		draftId: draft.draftId,
		filename: "pending.txt",
		size: 0,
	});
	const sendAttemptId = crypto.randomUUID();
	const now = Date.now();
	await fixture.database.execute({
		sql: "INSERT INTO send_attempts (idempotency_key,draft_id,mailbox_id,author_id,status,created_at,updated_at) VALUES (?,?,?,?,'pending',?,?)",
		args: [sendAttemptId, draft.draftId, mailbox.id, fixture.admin!.id, now, now],
	});
	const pendingFinish = Object.assign({}, latestDraft, {
		uploadId: pending.structuredContent.uploadId,
	});
	expect((await callTool("finishDraftAttachment", pendingFinish)).isError).toBe(true);
	const currentCopy = Object.assign({}, copyInput, latestDraft);
	expect((await callTool("copyAttachmentToDraft", currentCopy)).isError).toBe(true);
	await fixture.database.execute({
		sql: "DELETE FROM send_attempts WHERE idempotency_key=?",
		args: [sendAttemptId],
	});

	const { body: reduced } = await fixture.invokeRpc("agents.reduceGrant", {
		connectionId,
		grant: { mailboxId: mailbox.id, read: false, draft: true },
	});
	expect(reduced.error).toBeUndefined();
	const readInput = { messageId, attachmentId: source.id, index: 0 };
	expect((await callTool("readAttachmentChunk", readInput)).isError).toBe(true);
	expect((await callTool("copyAttachmentToDraft", currentCopy)).isError).toBe(true);
	const { body: revoked } = await fixture.invokeRpc("agents.revoke", { connectionId });
	expect(revoked.error).toBeUndefined();
	const invokeRevoked = createToolSession(fixture, connectionId);
	const denied = await invokeRevoked("tools/call", {
		name: "readAttachmentChunk",
		arguments: Object.assign({ mailboxId: mailbox.id }, readInput),
	});
	expect(denied.status).toBe(401);
});
