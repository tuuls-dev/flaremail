import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { AppError, agentConsentDecisionSchema, type AgentConsent } from "@flaremail/contracts";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { getCookie } from "hono/cookie";
import {
	createAgentConnection,
	revokeAgentConnection,
	validateAgentGrants,
} from "../../modules/agents/index";
import { resolveSessionUser } from "../../modules/identity/index";
import { listWorkspace } from "../../modules/organizations/index";
import { connectDatabase } from "../../platform/database/client";
import { logEvent } from "../../platform/observability/log";
import { hashSha256 } from "../../platform/security/password";
import { agentScope, type AgentEnvironment } from "./configuration";

const consent = new Hono<{ Bindings: AgentEnvironment }>();

consent.use("/oauth/*", async (context, next) => {
	context.header("Cache-Control", "no-store");
	context.header("Referrer-Policy", "no-referrer");
	context.header("X-Frame-Options", "DENY");
	await next();
});

consent.get("/oauth/authorize", (context) => {
	const url = new URL(context.req.url);
	return context.redirect(`/connect-agent${url.search}`, 303);
});

consent.get("/oauth/consent", async (context) => {
	const database = connectDatabase(context.env);

	try {
		const user = await resolveSessionUser(database, getCookie(context, "flaremail_session"));

		if (!user || user.mustChangePassword) {
			return context.json({ error: "Sign in with your Flaremail account to continue." }, 401);
		}

		const oauth = context.env.OAUTH_PROVIDER!;
		const request = await oauth.parseAuthRequest(context.req.raw);

		if (
			!request.codeChallenge ||
			request.codeChallengeMethod !== "S256" ||
			request.responseType !== "code"
		) {
			return context.json(
				{ error: "This client must use authorization code with S256 PKCE." },
				400,
			);
		}

		const { clientName, clientDomain, redirectHost } = await oauth.describeConsent(request);
		const { handle, headers } = await oauth.beginConsent(request);
		const { mailboxes } = await listWorkspace(database, user);
		const details: AgentConsent = {
			handle,
			accountId: user.id,
			accountEmail: user.email,
			clientName,
			clientDomain,
			redirectHost,
			mailboxes: mailboxes.map((mailbox) => ({
				mailboxId: mailbox.id,
				address: mailbox.address,
				name: mailbox.name,
				read: false,
				draft: false,
				send: false,
				reply: false,
				replyAll: false,
			})),
		};
		headers.set("Content-Type", "application/json");
		return new Response(JSON.stringify(details), { headers });
	} finally {
		database.close();
	}
});

consent.post("/oauth/consent", bodyLimit({ maxSize: 32 * 1024 }), async (context) => {
	const requestOrigin = new URL(context.req.url).origin;

	if (
		context.req.header("Origin") !== requestOrigin ||
		context.req.header("Sec-Fetch-Site") === "cross-site"
	) {
		return context.json({ error: "Consent must be submitted from Flaremail." }, 403);
	}

	const body = await readConsentBody(context.req.raw);

	const decision = agentConsentDecisionSchema.safeParse(body);

	if (!decision.success) {
		return context.json({ error: "Choose at least one permission for an inbox, or decline." }, 400);
	}

	const database = connectDatabase(context.env);

	try {
		const user = await resolveSessionUser(database, getCookie(context, "flaremail_session"));

		if (!user || user.mustChangePassword) {
			return context.json({ error: "Sign in with your Flaremail account to continue." }, 401);
		}

		if (user.id !== decision.data.accountId) {
			return context.json(
				{ error: "The signed-in account changed. Start the connection again." },
				409,
			);
		}

		const oauth = context.env.OAUTH_PROVIDER!;

		if (!decision.data.approve) {
			const denied = await oauth.denyConsent(context.req.raw, decision.data.handle);
			return createConsentResponse(denied.redirectTo, denied.headers);
		}

		await validateAgentGrants(database, user, decision.data.grants);
		const { request, headers } = await oauth.approveConsent(context.req.raw, decision.data.handle, {
			scope: [agentScope],
		});
		const client = await oauth.describeConsent(request);
		const connectionId = await hashSha256(decision.data.handle);
		await createAgentConnection(
			database,
			user,
			{
				id: request.clientId,
				name: client.clientName,
				host: client.redirectHost,
			},
			decision.data.grants,
			connectionId,
		);

		try {
			const grant = await oauth.completeAuthorization({
				request,
				userId: user.id,
				scope: [agentScope],
				metadata: { label: "Flaremail agent connection" },
				props: { connectionId },
				revokeExistingGrants: false,
			});
			return createConsentResponse(grant.redirectTo, headers);
		} catch (error) {
			await revokeAgentConnection(database, user.id, connectionId);
			throw error;
		}
	} finally {
		database.close();
	}
});

async function readConsentBody(request: Request) {
	try {
		return await request.json();
	} catch (error) {
		if (!(error instanceof SyntaxError)) throw error;
		return null;
	}
}

function createConsentResponse(redirectTo: string, headers: Headers) {
	// The SPA navigates the top-level page. A fetch redirect to the OAuth client would require CORS.
	headers.delete("Location");
	headers.set("Content-Type", "application/json");
	return new Response(JSON.stringify({ redirectTo }), { headers });
}

consent.onError((error, context) => {
	if (error instanceof AppError) {
		return context.json({ error: error.message }, 400);
	}

	if (error instanceof AuthorizationError || error instanceof CimdFetchError) {
		return context.json(
			{ error: "This authorization request is invalid or expired. Start the connection again." },
			400,
		);
	}

	logEvent("agent.consent_error", { errorType: error.name });
	return context.json({ error: "Flaremail could not complete the connection." }, 500);
});

export const fetchAgentConsent = consent.fetch;
