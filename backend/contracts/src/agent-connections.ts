import { z } from "zod";
import { id } from "./identity.ts";

export const agentGrantSchema = z.object({
	mailboxId: id,
	read: z.boolean(),
	draft: z.boolean(),
	send: z.boolean(),
	reply: z.boolean(),
	replyAll: z.boolean(),
});

export const agentGrantInputSchema = agentGrantSchema.partial({
	send: true,
	reply: true,
	replyAll: true,
});

export const agentPermissions = ["read", "draft", "send", "reply", "replyAll"] as const;

export function hasAgentPermissions(grant: AgentGrantInput) {
	return agentPermissions.some((permission) => grant[permission]);
}

export const agentMailboxSchema = agentGrantSchema.extend({
	address: z.string(),
	name: z.string(),
});

export const agentConnectionSchema = z.object({
	id,
	clientName: z.string(),
	clientHost: z.string(),
	createdAt: z.number(),
	mailboxes: z.array(agentMailboxSchema),
});

export const agentConsentSchema = z.object({
	handle: z.string(),
	accountId: id,
	accountEmail: z.string(),
	clientName: z.string(),
	clientDomain: z.string().optional(),
	redirectHost: z.string(),
	mailboxes: z.array(agentMailboxSchema),
});

export const agentConsentDecisionSchema = z.discriminatedUnion("approve", [
	z.object({
		handle: z.string().min(1).max(256),
		accountId: id,
		approve: z.literal(true),
		grants: z.array(agentGrantInputSchema).min(1).max(100),
	}),
	z.object({ handle: z.string().min(1).max(256), accountId: id, approve: z.literal(false) }),
]);

export type AgentGrant = z.infer<typeof agentGrantSchema>;
export type AgentGrantInput = z.infer<typeof agentGrantInputSchema>;
export type AgentPermission = (typeof agentPermissions)[number];
export type AgentConnection = z.infer<typeof agentConnectionSchema>;
export type AgentConsent = z.infer<typeof agentConsentSchema>;
