<script lang="ts">
	import Dialog from "../../components/ui/Dialog.svelte";
	import { canAttemptDraft, type DraftBatch, type DraftBatchOutcome } from "./draft-actions";

	let {
		batch,
		onconfirm,
		onclose,
	}: {
		batch: DraftBatch;
		onconfirm: () => Promise<DraftBatchOutcome[]>;
		onclose: () => void;
	} = $props();
	let open = $state(true);
	let running = $state(false);
	let outcomes = $state.raw<DraftBatchOutcome[] | null>(null);
	const isSend = $derived.by(() => batch.action === "send");
	const actionLabel = $derived.by(() => (isSend ? "Send" : "Discard"));
	const attemptCount = $derived(
		batch.targets.filter((target) => canAttemptDraft(batch.action, target)).length,
	);
	const draftCountLabel = $derived(`${attemptCount} ${attemptCount === 1 ? "draft" : "drafts"}`);
	const statusLabels: Record<DraftBatchOutcome["status"], string> = {
		sent: "Sent",
		discarded: "Discarded",
		skipped: "Skipped",
		failed: "Failed",
		unresolved: "Unconfirmed",
		notAttempted: "Not attempted",
	};
	const completedCount = $derived.by(
		() =>
			outcomes?.filter((outcome) => outcome.status === "sent" || outcome.status === "discarded")
				.length ?? 0,
	);

	async function confirmBatch() {
		if (running || !attemptCount) return;
		running = true;

		try {
			outcomes = await onconfirm();
		} finally {
			running = false;
		}
	}
</script>

<Dialog
	bind:open
	{onclose}
	preventClose={running}
	title={outcomes ? `${actionLabel} results` : `${actionLabel} selected drafts?`}
	description={outcomes
		? ""
		: isSend
			? "Review the recipients before sending. Drafts without recipients will be skipped."
			: "Discarding permanently removes the selected drafts."}
>
	{#if outcomes}
		<p class="batch-summary" role="status">
			{completedCount} of {outcomes.length}
			{isSend ? "sent" : "discarded"}.
		</p>
		<ul class="batch-items">
			{#each outcomes as outcome (outcome.id)}
				<li>
					<strong>{outcome.subject}</strong>
					<span>{statusLabels[outcome.status]}{outcome.detail ? ` · ${outcome.detail}` : ""}</span>
				</li>
			{/each}
		</ul>
		<div class="form-actions"><button class="button primary" onclick={onclose}>Done</button></div>
	{:else}
		<ul class="batch-items">
			{#each batch.targets as target (target.id)}
				<li>
					<strong>{target.subject}</strong>
					{#if isSend}
						<span>{target.recipients.join(", ") || "Skipped · No recipients"}</span>
					{/if}
				</li>
			{/each}
		</ul>
		{#if running}<p class="batch-summary" role="status">
				{isSend ? "Sending" : "Discarding"}
				{draftCountLabel}…
			</p>{/if}
		<div class="form-actions">
			<button class="button" onclick={onclose} disabled={running}>Cancel</button>
			<button
				class="button"
				class:primary={isSend}
				class:danger={!isSend}
				onclick={confirmBatch}
				disabled={running || !attemptCount}>{actionLabel} {draftCountLabel}</button
			>
		</div>
	{/if}
</Dialog>

<style>
	.batch-items {
		padding: 0;
		margin: 0;
		list-style: none;
		max-height: min(40dvh, 300px);
		overflow-y: auto;
		border-block: 1px solid var(--color-border);
	}
	.batch-items li {
		display: grid;
		gap: 4px;
		padding: 10px 4px;
		overflow-wrap: anywhere;
		font-size: 13px;
	}
	.batch-items li + li {
		border-top: 1px solid var(--color-border);
	}
	.batch-items span,
	.batch-summary {
		color: var(--color-muted);
		font-size: 12px;
	}
	.form-actions {
		margin-top: 18px;
	}
</style>
