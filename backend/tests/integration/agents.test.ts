import { expect, it } from "bun:test";
import type { OAuthResourceContext } from "@cloudflare/workers-oauth-provider";
import { createAgentConnection } from "../../src/modules/agents/index";
import { createMailbox, setGrant } from "../../src/modules/mailboxes/index";
import { getDraft, saveDraft } from "../../src/modules/mail/index";
import { handleAgentTools } from "../../src/transport/mcp/tools";
import { createTestFixture, createTestMailbox } from "./helpers";

const endpoint = "http://mail.test/mcp";
const client = { id: "mcp-test-client", name: "Test client", host: "client.test" };

interface TestMcpResult {
	tools: { name: string }[];
	isError?: boolean;
	structuredContent: { inboxes: unknown[]; draftId: string; version: number };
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

	return async function invokeMcp(method: string, params?: Record<string, unknown>) {
		const request = new Request(endpoint, {
			method: "POST",
			headers: {
				Accept: "application/json, text/event-stream",
				"Content-Type": "application/json",
			},
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
		});
		const response = await handleAgentTools(request, fixture.database, context);

		if (!response.ok) {
			return { status: response.status };
		}

		const body = (await response.json()) as { result: TestMcpResult };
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
	]);
	const listed = await invokeMcp("tools/call", { name: "listInboxes", arguments: {} });
	expect(listed.result?.structuredContent.inboxes).toEqual([
		{
			mailboxId: mailbox.id,
			name: mailbox.name,
			address: mailbox.address,
			read: true,
			draft: true,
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
