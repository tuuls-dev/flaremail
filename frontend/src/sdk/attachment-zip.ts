/* eslint-disable no-await-in-loop -- Read one file at a time to bound concurrent chunk requests. */
import type { Attachment } from "@flaremail/contracts";
import { zipSync } from "fflate";
import { downloadFile, readAttachment } from "./attachments";

export function nameZipEntries(filenames: string[]) {
	const usedNames = new Set<string>();
	return filenames.map((filename) => {
		let safeName = Array.from(filename.normalize("NFC"), (character) =>
			character.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(character) ? "_" : character,
		)
			.join("")
			.slice(0, 200)
			.trim()
			.replace(/^\.+|[. ]+$/g, "");
		safeName = safeName || "attachment";

		if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(safeName)) {
			safeName = "_" + safeName;
		}

		const extensionIndex = safeName.lastIndexOf(".");
		const stem = extensionIndex > 0 ? safeName.slice(0, extensionIndex) : safeName;
		const extension = extensionIndex > 0 ? safeName.slice(extensionIndex) : "";
		let uniqueName = safeName;
		let suffix = 2;

		while (usedNames.has(uniqueName.toLowerCase())) {
			const suffixLabel = " (" + suffix++ + ")";
			uniqueName = stem + suffixLabel + extension;
		}

		usedNames.add(uniqueName.toLowerCase());
		return uniqueName;
	});
}

export async function downloadAttachmentZip(
	mailboxId: string,
	attachments: Attachment[],
	reportProgress: (count: number) => void,
	signal: AbortSignal,
) {
	const entries: Record<string, Uint8Array> = Object.create(null);
	const names = nameZipEntries(attachments.map((attachment) => attachment.filename));

	for (const [index, attachment] of attachments.entries()) {
		try {
			const file = await readAttachment(mailboxId, attachment.id, signal);
			entries[names[index]] = file.bytes;
			const completedCount = index + 1;
			reportProgress(completedCount);
		} catch (error) {
			signal.throwIfAborted();
			const message = "Could not add “" + attachment.filename + "” to the ZIP.";
			throw new Error(message, { cause: error });
		}
	}

	signal.throwIfAborted();
	const zip = zipSync(entries, { level: 0 });
	downloadFile(new Blob([zip], { type: "application/zip" }), "attachments.zip");
}
