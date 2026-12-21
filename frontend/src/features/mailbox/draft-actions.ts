import type { Draft } from "@flaremail/contracts";
import { describeError, mutate, RpcError } from "../../sdk/client";

export type DraftAction = "send" | "discard";
type DraftTarget = {
	id: string;
	version: number;
	subject: string;
	recipients: string[];
};
export type DraftBatch = {
	action: DraftAction;
	mailboxId: string;
	targets: DraftTarget[];
};
export type DraftBatchOutcome = {
	id: string;
	subject: string;
	status: "sent" | "discarded" | "skipped" | "failed" | "unresolved" | "notAttempted";
	detail?: string;
};

export function canSelectDraft(draft: Draft) {
	return draft.sendStatus === null || draft.sendStatus === "failed";
}

export function prepareDraftBatch(
	action: DraftAction,
	mailboxId: string,
	drafts: Draft[],
): DraftBatch {
	return {
		action,
		mailboxId,
		targets: drafts.map((draft) => ({
			id: draft.id,
			version: draft.version,
			subject: draft.subject || "Untitled draft",
			recipients: [...draft.to, ...draft.cc, ...draft.bcc],
		})),
	};
}

export function canAttemptDraft(action: DraftAction, target: DraftTarget) {
	return action === "discard" || target.recipients.length > 0;
}

type DraftResult = Pick<DraftBatchOutcome, "status" | "detail">;

async function applyDraftAction(batch: DraftBatch, target: DraftTarget): Promise<DraftResult> {
	const { id, version } = target;

	if (batch.action === "discard") {
		await mutate("drafts.discard", { mailboxId: batch.mailboxId, id, version });
		return { status: "discarded" };
	}

	const result = await mutate("mail.send", {
		mailboxId: batch.mailboxId,
		draftId: id,
		version,
		idempotencyKey: crypto.randomUUID(),
	});

	if (result.status === "pending" || result.status === "unknown") {
		return {
			status: "unresolved",
			detail: result.error ?? "The send is still being processed. Do not resend this draft.",
		};
	}

	return { status: result.status, detail: result.error ?? undefined };
}

function describeDraftActionError(
	error: unknown,
	action: DraftAction,
): DraftResult & { stopReason?: string } {
	if (!(error instanceof RpcError) || ["NETWORK", "PROTOCOL", "INTERNAL"].includes(error.kind)) {
		return {
			status: "unresolved",
			detail:
				action === "send"
					? "The server did not confirm the result. Check the draft before trying to send again."
					: "The server did not confirm the result. Check the Drafts list before trying again.",
			stopReason: "The previous request could not be confirmed.",
		};
	}

	const stopReasons: Record<string, string> = {
		UNAUTHORIZED: "Mailbox access was denied.",
		FORBIDDEN: "Mailbox access was denied.",
		RATE_LIMITED: "The server rate limit was reached.",
	};
	return { status: "failed", detail: describeError(error), stopReason: stopReasons[error.kind] };
}

export async function runDraftBatch(batch: DraftBatch, isCurrentScope: () => boolean) {
	const outcomes: DraftBatchOutcome[] = [];
	let stopReason = "";

	for (const target of batch.targets) {
		const { id, subject } = target;

		if (!canAttemptDraft(batch.action, target)) {
			outcomes.push({ id, subject, status: "skipped", detail: "Add at least one recipient." });
			continue;
		}

		if (stopReason || !isCurrentScope()) {
			outcomes.push({
				id,
				subject,
				status: "notAttempted",
				detail: stopReason || "The mailbox view changed.",
			});
			continue;
		}

		try {
			// Keep sends sequential so an unconfirmed request can stop the rest of the batch.
			// eslint-disable-next-line no-await-in-loop
			const result = await applyDraftAction(batch, target);
			outcomes.push(Object.assign({ id, subject }, result));
		} catch (error) {
			const {
				status,
				detail,
				stopReason: failureReason,
			} = describeDraftActionError(error, batch.action);
			outcomes.push({ id, subject, status, detail });
			stopReason = failureReason ?? "";
		}
	}

	return outcomes;
}
