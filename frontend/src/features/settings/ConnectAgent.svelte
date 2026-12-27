<script lang="ts">
	import { onMount } from "svelte";
	import { hasAgentPermissions, type AgentConsent } from "@flaremail/contracts";
	import AuthLayout from "../../app/layouts/AuthLayout.svelte";
	import Checkbox from "../../components/ui/Checkbox.svelte";
	import Login from "../auth/Login.svelte";
	import { authState } from "../auth/state.svelte";

	let consent = $state<AgentConsent | null>(null);
	let loading = $state(true);
	let submitting = $state(false);
	let errorMessage = $state("");
	const hasGrants = $derived(consent?.mailboxes.some(hasAgentPermissions));
	const framed = window.top !== window.self;

	async function loadConsent() {
		loading = true;
		errorMessage = "";

		try {
			const response = await fetch(`/oauth/consent${window.location.search}`);
			const details = await response.json();

			if (!response.ok) {
				const message = details.error || "Start the connection again from your agent.";
				throw new Error(message);
			}

			consent = details;
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : "Could not load the access request.";
		} finally {
			loading = false;
		}
	}

	async function submitConsent(approve: boolean) {
		if (!consent || submitting) return;
		submitting = true;
		errorMessage = "";

		try {
			const response = await fetch("/oauth/consent", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					handle: consent.handle,
					accountId: consent.accountId,
					approve,
					grants: consent.mailboxes.filter(hasAgentPermissions),
				}),
			});
			const result = await response.json();

			if (!response.ok) {
				const message = result.error || "Could not complete the connection.";
				throw new Error(message);
			}

			window.location.assign(result.redirectTo);
		} catch (error) {
			errorMessage = error instanceof Error ? error.message : "Could not complete the connection.";
			submitting = false;
		}
	}

	onMount(() => {
		if (!framed && authState.session) void loadConsent();
	});
</script>

<svelte:head><title>Connect an agent · Flaremail</title></svelte:head>

{#if framed}
	<AuthLayout>
		<div class="consent"><p>Open this request in its own tab to continue.</p></div>
	</AuthLayout>
{:else if !authState.session}
	<Login onsignedin={loadConsent} />
{:else}
	<AuthLayout>
		<div class="consent">
			<h1>Connect an agent</h1>
			{#if loading}
				<p>Loading the access request…</p>
			{:else if consent}
				<p class="request">
					<strong>{consent.clientName}</strong> ({consent.clientDomain ?? consent.redirectHost}) is
					requesting access to inboxes for {consent.accountEmail}.
				</p>
				{#if consent.clientDomain && consent.clientDomain !== consent.redirectHost}
					<p class="request">After approval, Flaremail returns you to {consent.redirectHost}.</p>
				{/if}
				<p class="muted">
					Choose what this client can do in each inbox. Sending and replying deliver real email.
				</p>
				<form
					class="form-stack"
					onsubmit={(event) => {
						event.preventDefault();
						void submitConsent(true);
					}}
				>
					{#each consent.mailboxes as mailbox (mailbox.mailboxId)}
						<fieldset disabled={submitting}>
							<legend>{mailbox.address}</legend>
							<Checkbox label="Read mail and attachments" showLabel bind:checked={mailbox.read} />
							<Checkbox
								label="Save drafts with attachments"
								showLabel
								bind:checked={mailbox.draft}
							/>
							<Checkbox label="Send new email" showLabel bind:checked={mailbox.send} />
							<Checkbox label="Reply to sender" showLabel bind:checked={mailbox.reply} />
							<Checkbox label="Reply to all recipients" showLabel bind:checked={mailbox.replyAll} />
						</fieldset>
					{:else}
						<p>You do not have an inbox to connect.</p>
					{/each}
					<div class="actions">
						<button
							class="button"
							type="button"
							disabled={submitting}
							onclick={() => submitConsent(false)}>Decline</button
						>
						<button class="button primary" disabled={!hasGrants || submitting}
							>Allow selected access</button
						>
					</div>
				</form>
			{/if}
			{#if errorMessage}<p class="form-error" role="alert">{errorMessage}</p>{/if}
		</div>
	</AuthLayout>
{/if}

<style>
	.consent {
		width: 100%;
		max-width: 440px;
		min-width: 0;
	}
	.consent h1 {
		margin-bottom: 16px;
	}
	.request {
		overflow-wrap: anywhere;
	}
	fieldset {
		display: flex;
		flex-direction: column;
		align-items: stretch;
		border: 1px solid var(--color-border);
		padding: 8px 12px 12px;
		border-radius: 8px;
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.actions {
		display: flex;
		justify-content: flex-end;
		gap: 8px;
		flex-wrap: wrap;
	}
	@media (max-width: 600px) {
		.actions {
			flex-direction: column;
			align-items: stretch;
		}
		.actions .button {
			width: 100%;
			min-height: 44px;
			white-space: normal;
		}
	}
</style>
