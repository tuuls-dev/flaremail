import type { Attachment } from "@flaremail/contracts";

const imageTypes = new Map([
	["jpg", "image/jpeg"],
	["jpeg", "image/jpeg"],
	["png", "image/png"],
	["gif", "image/gif"],
	["webp", "image/webp"],
	["avif", "image/avif"],
]);
const supportedImageTypes = new Set(imageTypes.values());

export type PreviewSelection = { attachment: Attachment; trigger: HTMLElement };

export function getPreviewContentType(attachment: Attachment) {
	const contentType = attachment.contentType.split(";")[0].trim().toLowerCase();

	if (contentType === "application/pdf" || supportedImageTypes.has(contentType)) {
		return contentType;
	}

	if (!contentType || contentType === "application/octet-stream") {
		const extension = attachment.filename.split(".").pop()?.toLowerCase() ?? "";
		return extension === "pdf" ? "application/pdf" : (imageTypes.get(extension) ?? null);
	}

	return null;
}

export function describeAttachmentType(attachment: Attachment) {
	const extension = attachment.filename.match(/\.([a-z0-9]{1,8})$/i)?.[1];

	if (extension) {
		return extension.toUpperCase();
	}

	const contentType = getPreviewContentType(attachment);
	return contentType?.split("/")[1].toUpperCase() ?? "File";
}
