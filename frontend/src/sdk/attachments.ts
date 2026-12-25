/* eslint-disable no-await-in-loop -- Fetch binary chunks sequentially to bound memory and avoid flooding the Worker. */
import { CHUNK_SIZE } from "@flaremail/contracts";
import { query } from "./client";

export async function readAttachment(mailboxId: string, blobId: string, signal?: AbortSignal) {
	const firstChunk = await query("attachments.chunk", { mailboxId, blobId, index: 0 }, signal);
	const content = new Uint8Array(firstChunk.size);
	assertChunkSize(firstChunk.bytes, Math.min(CHUNK_SIZE, content.length));
	content.set(firstChunk.bytes);

	for (let offset = CHUNK_SIZE; offset < firstChunk.size; offset += CHUNK_SIZE) {
		const chunk = await query(
			"attachments.chunk",
			{ mailboxId, blobId, index: offset / CHUNK_SIZE },
			signal,
		);
		const remainingBytes = content.length - offset;
		assertChunkSize(chunk.bytes, Math.min(CHUNK_SIZE, remainingBytes));
		content.set(chunk.bytes, offset);
	}

	return { bytes: content, filename: firstChunk.filename, contentType: firstChunk.contentType };
}

function assertChunkSize(bytes: Uint8Array, expectedSize: number) {
	if (bytes.length !== expectedSize) {
		throw new Error("This attachment is incomplete. Try downloading it again.");
	}
}

export async function downloadAttachment(mailboxId: string, blobId: string, signal?: AbortSignal) {
	const attachment = await readAttachment(mailboxId, blobId, signal);
	signal?.throwIfAborted();
	downloadFile(
		new Blob([attachment.bytes], { type: "application/octet-stream" }),
		attachment.filename,
	);
}

export function downloadFile(file: Blob, filename: string) {
	const objectUrl = URL.createObjectURL(file);
	const anchor = document.createElement("a");
	anchor.href = objectUrl;
	anchor.download = filename;
	anchor.click();
	setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export function formatFileSize(size: number) {
	if (size < 1024) {
		return `${size} B`;
	}

	const sizeInKilobytes = size / 1024;

	if (size < 1024 * 1024) {
		return `${Math.round(sizeInKilobytes)} KB`;
	}

	return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
