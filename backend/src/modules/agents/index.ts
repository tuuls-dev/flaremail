export {
	createAgentConnection,
	findAgentUser,
	listAgentConnections,
	listAgentInboxes,
	reduceAgentGrant,
	reserveAgentRequest,
	revokeAgentConnection,
	validateAgentGrants,
	type AgentIdentity,
} from "./connections";
export { searchAgentMail, readAgentThread, createAgentDraft, updateAgentDraft } from "./mail";
export { sendAgentMail } from "./outbound";
export {
	listAgentMessageAttachments,
	readAgentAttachmentChunk,
	beginAgentDraftAttachment,
	uploadAgentDraftAttachmentChunk,
	finishAgentDraftAttachment,
	copyAgentAttachmentToDraft,
} from "./attachments";
