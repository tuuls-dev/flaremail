<script lang="ts">
	import { onMount } from "svelte";
	import { agentPermissions, type AgentGrant, type Result } from "@flaremail/contracts";
	import { toast } from "svelte-sonner";
	import Icon from "../../components/ui/Icon.svelte";
	import { describeError, mutate, query } from "../../sdk/client";

	let details = $state<Result<"agents.list"> | null>(null);
	let errorMessage = $state("");
	let busy = $state(false);
	let showSetupPrompt = $state(false);
	const removalLabels = {
		read: "Remove read access",
		draft: "Remove draft access",
		send: "Remove send access",
		reply: "Remove reply access",
		replyAll: "Remove reply-all access",
	};
	const setupPrompt = $derived.by(() => {
		const endpoint = details?.endpoint;

		if (!endpoint) {
			return "";
		}

		return `Help me connect Flaremail to this agent.

MCP server URL: ${endpoint}
Transport: Streamable HTTP. Authentication: OAuth.

Add this as a custom remote MCP server if you can. If I need to configure it myself, show me the steps for this client. If custom remote MCP with OAuth isn't supported, tell me what is missing.

When Flaremail asks for consent, let me sign in and choose which inboxes and permissions to grant. Once connected, call listInboxes and report the available inboxes and permissions. Don't read messages, create drafts, send email, or reply during setup.`;
	});

	async function copySetupPrompt() {
		try {
			await navigator.clipboard.writeText(setupPrompt);
			toast.success("Setup prompt copied. Paste it into your agent.");
		} catch (error) {
			toast.error(describeError(error));
			showSetupPrompt = true;
		}
	}

	async function loadConnections() {
		errorMessage = "";

		try {
			details = await query("agents.list", {});
		} catch (error) {
			errorMessage = describeError(error);
		}
	}

	async function changeConnection(connectionId: string, grant?: AgentGrant) {
		busy = true;

		try {
			if (grant) {
				await mutate("agents.reduceGrant", { connectionId, grant });
			} else {
				await mutate("agents.revoke", { connectionId });
			}

			await loadConnections();
			const message = grant ? "Permissions updated" : "Connection revoked";
			toast.success(message);
		} catch (error) {
			toast.error(describeError(error));
		} finally {
			busy = false;
		}
	}

	onMount(() => void loadConnections());
</script>

<section>
	<div class="section-title">
		<Icon name="key" />
		<h2>Agent connections</h2>
	</div>
	{#if details?.endpoint}
		<label class="field">
			MCP server URL
			<input value={details.endpoint} readonly />
			<small
				>Use this URL to connect an agent to Flaremail. Sending, replying, and replying all require
				separate permissions.</small
			>
		</label>
		<button class="button setup-button" type="button" onclick={copySetupPrompt}>
			Copy setup prompt
		</button>
		{#if showSetupPrompt}
			<label class="field">
				Select and copy this prompt
				<textarea value={setupPrompt} rows="8" readonly></textarea>
			</label>
		{/if}
	{:else if details}
		<p class="muted">New agent connections are not enabled on this instance.</p>
	{/if}
	{#if errorMessage}<p class="form-error" role="alert">{errorMessage}</p>{/if}
	{#if details}
		{#each details.connections as connection (connection.id)}
			<div class="connection">
				<div class="connection-header">
					<div>
						<strong>{connection.clientName}</strong><br /><small>{connection.clientHost}</small>
					</div>
					<button class="button" disabled={busy} onclick={() => changeConnection(connection.id)}
						>Revoke connection</button
					>
				</div>
				{#each connection.mailboxes as mailbox (mailbox.mailboxId)}
					<div class="mailbox">
						<span>{mailbox.address}</span>
						{#each agentPermissions as permission (permission)}
							{#if mailbox[permission]}
								<button
									class="button"
									disabled={busy}
									onclick={() =>
										changeConnection(
											connection.id,
											Object.assign({}, mailbox, { [permission]: false }),
										)}
								>
									{removalLabels[permission]}
								</button>
							{/if}
						{/each}
					</div>
				{:else}
					<p class="muted">This connection has no accessible inboxes.</p>
				{/each}
			</div>
		{:else}
			<p class="muted">No connected agents.</p>
		{/each}
	{/if}
</section>

<style>
	section {
		border-top: 1px solid var(--border);
		padding-block: 24px;
	}
	.section-title,
	.connection-header,
	.mailbox {
		display: flex;
		align-items: center;
		gap: 8px 12px;
		flex-wrap: wrap;
	}
	.section-title {
		margin-bottom: 16px;
	}
	.section-title h2 {
		margin: 0;
		font-size: 1rem;
	}
	.setup-button {
		margin-top: 8px;
	}
	.connection {
		padding-top: 16px;
	}
	.connection-header {
		justify-content: space-between;
	}
	.mailbox {
		padding-top: 8px;
	}
	.mailbox span {
		flex: 1 1 auto;
		overflow-wrap: anywhere;
	}
</style>
