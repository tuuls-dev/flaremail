export {
	listMail,
	readThread,
	readThreadText,
	type ThreadTextPage,
	countMailboxMessages,
	listLabels,
	updateMail,
	restoreMessageFolders,
	labelMail,
	createLabel,
	removeLabel,
} from "./service";
export {
	getDraft,
	listDrafts,
	listDraftAttachments,
	saveDraft,
	writeDraft,
	discardDraft,
	assertDraftEditable,
} from "./drafts";
export {
	beginUpload,
	uploadChunk,
	downloadChunk,
	copyAttachment,
	listMessageAttachments,
	requireMessageAttachment,
	readMessageAttachmentChunk,
	createDraftUpload,
	writeUploadChunk,
	assertAttachmentComplete,
	copyStoredAttachment,
	mapAttachmentRecord,
} from "./blobs";
export { sendMail, sendAuthorizedMail, type MailToSend } from "./send";
export { ingestEmail } from "./ingest";
