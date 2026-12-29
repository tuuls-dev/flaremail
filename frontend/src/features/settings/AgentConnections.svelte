<script lang="ts">
	import { onMount } from "svelte";
	import {
		agentPermissions,
		type AgentConnection,
		type AgentGrant,
		type AgentPermission,
		type Result,
	} from "@flaremail/contracts";
	import { toast } from "svelte-sonner";
	import Dialog from "../../components/ui/Dialog.svelte";
	import Icon from "../../components/ui/Icon.svelte";
	import { describeError, mutate, query } from "../../sdk/client";

	type AgentMailbox = AgentConnection["mailboxes"][number];
	type AccessEditor = { connection: AgentConnection; mailbox: AgentMailbox; grant: AgentGrant };

	let details = $state<Result<"agents.list"> | null>(null);
	let errorMessage = $state("");
	let busy = $state(false);
	let showSetupPrompt = $state(false);
	let showServerUrl = $state(false);
	let accessEditor = $state<AccessEditor | null>(null);
	let disconnectTarget = $state<AgentConnection | null>(null);
	let reviewRemoval = $state(false);
	let returnFocusTarget: HTMLElement | null = null;
	const permissionLabels: Record<AgentPermission, string> = {
		read: "Read",
		draft: "Draft",
		send: "Send",
		reply: "Reply",
		replyAll: "Reply all",
	};
	const removedPermissions = $derived.by(() =>
		accessEditor
			? agentPermissions.filter(
					(permission) => accessEditor?.mailbox[permission] && !accessEditor.grant[permission],
				)
			: [],
	);
	const setupPrompt = $derived.by(() => {
		const endpoint = details?.endpoint;
		if (!endpoint) return "";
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

	async function copyServerUrl() {
		if (!details?.endpoint) return;

		try {
			await navigator.clipboard.writeText(details.endpoint);
			toast.success("Server URL copied.");
		} catch (error) {
			toast.error(describeError(error));
			showServerUrl = true;
		}
	}

	async function loadConnections() {
		errorMessage = "";

		try {
			details = await query("agents.list", {});
			return true;
		} catch (error) {
			errorMessage = describeError(error);
			return false;
		}
	}

	function formatConnectionDate(createdAt: number) {
		return new Date(createdAt).toLocaleString(undefined, {
			dateStyle: "medium",
			timeStyle: "short",
		});
	}

	function openAccessEditor(connection: AgentConnection, mailbox: AgentMailbox, event: MouseEvent) {
		returnFocusTarget = event.currentTarget as HTMLElement;
		accessEditor = { connection, mailbox, grant: Object.assign({}, mailbox) };
		reviewRemoval = false;
	}

	function openDisconnectConfirmation(connection: AgentConnection, event: MouseEvent) {
		returnFocusTarget = event.currentTarget as HTMLElement;
		disconnectTarget = connection;
	}

	async function changeConnection(connectionId: string, grant?: AgentGrant) {
		if (busy) return;
		busy = true;

		try {
			if (grant) {
				await mutate("agents.reduceGrant", { connectionId, grant });
			} else {
				await mutate("agents.revoke", { connectionId });
			}

			accessEditor = null;
			disconnectTarget = null;
			const reloaded = await loadConnections();
			const successMessage = grant ? "Permissions updated." : "Agent disconnected.";
			toast.success(successMessage);

			if (!reloaded) {
				toast.error("The change was saved, but the connection list could not be refreshed.");
			}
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
	<p class="section-description">
		See which agents can access your inboxes and manage what they can do.
	</p>

	{#if details?.endpoint}
		<details class="setup">
			<summary>Connect an agent</summary>
			<div class="setup-content">
				<p>Use the setup prompt or server URL to connect an agent to Flaremail.</p>
				<label class="field">MCP server URL <input value={details.endpoint} readonly /></label>
				<div class="setup-actions">
					<button class="button" type="button" onclick={copyServerUrl}>Copy URL</button>
					<button class="button" type="button" onclick={copySetupPrompt}>Copy setup prompt</button>
				</div>
				{#if showServerUrl}<p class="copy-help">
						Could not copy automatically. Select and copy the URL above.
					</p>{/if}
				{#if showSetupPrompt}
					<label class="field"
						>Select and copy this prompt <textarea value={setupPrompt} rows="8" readonly
						></textarea></label
					>
				{/if}
			</div>
		</details>
	{:else if details}
		<p class="muted">New agent connections are not enabled on this instance.</p>
	{/if}

	{#if errorMessage}
		<div class="load-error" role="alert">
			<span>{errorMessage}</span> <button class="button" onclick={loadConnections}>Retry</button>
		</div>
	{:else if !details}
		<p class="muted" role="status">Loading agent connections…</p>
	{/if}

	{#if details}
		<div class="connections-heading">
			<h3>Connected agents</h3>
			<span>{details.connections.length}</span>
		</div>
		<div class="connections">
			{#each details.connections as connection (connection.id)}
				<article class="connection">
					<div class="connection-header">
						<div class="connection-identity">
							<strong>{connection.clientName}</strong>
							<p>
								{connection.clientHost} · Connected {formatConnectionDate(connection.createdAt)}
							</p>
							<p>
								{connection.mailboxes.length}
								{connection.mailboxes.length === 1 ? "inbox" : "inboxes"} · ID {connection.id.slice(
									0,
									8,
								)}
							</p>
						</div>
						<button
							class="button disconnect"
							disabled={busy || !!errorMessage}
							onclick={(event) => openDisconnectConfirmation(connection, event)}>Disconnect</button
						>
					</div>
					<div class="mailboxes">
						{#each connection.mailboxes as mailbox (mailbox.mailboxId)}
							<div class="mailbox">
								<div class="mailbox-content">
									<strong>{mailbox.address}</strong>
									<ul class="permissions" aria-label="Granted permissions for {mailbox.address}">
										{#each agentPermissions as permission (permission)}
											{#if mailbox[permission]}<li>{permissionLabels[permission]}</li>{/if}
										{/each}
									</ul>
								</div>
								<button
									class="button edit-access"
									disabled={busy || !!errorMessage}
									aria-label="Edit access for {mailbox.address} in {connection.clientName}"
									onclick={(event) => openAccessEditor(connection, mailbox, event)}
									>Edit access</button
								>
							</div>
						{:else}
							<p class="empty-inboxes">This connection has no accessible inboxes.</p>
						{/each}
					</div>
				</article>
			{:else}
				<p class="empty-connections">
					{details.endpoint
						? "No connected agents yet. Use “Connect an agent” to get started."
						: "No connected agents."}
				</p>
			{/each}
		</div>
	{/if}
</section>

{#if accessEditor}
	<Dialog
		open={true}
		onclose={() => (accessEditor = null)}
		preventClose={busy}
		returnFocusTo={() => returnFocusTarget}
		title={reviewRemoval ? "Confirm access changes" : "Edit inbox access"}
		description={reviewRemoval
			? "Review the permissions being removed."
			: "Uncheck the permissions this agent should no longer have."}
	>
		<div class="dialog-context">
			<strong>{accessEditor.mailbox.address}</strong><span
				>{accessEditor.connection.clientName} · {formatConnectionDate(
					accessEditor.connection.createdAt,
				)} · ID {accessEditor.connection.id.slice(0, 8)}</span
			>
		</div>
		{#if reviewRemoval}
			<p>
				Remove <strong
					>{removedPermissions.map((permission) => permissionLabels[permission]).join(", ")}</strong
				> access?
			</p>
			{#if removedPermissions.length === agentPermissions.filter((permission) => accessEditor?.mailbox[permission]).length}<p
				>
					This agent will no longer have access to this inbox.
				</p>{/if}
			<p class="dialog-note">To restore removed access, reconnect the agent and grant it again.</p>
			<div class="form-actions">
				<button class="button" disabled={busy} onclick={() => (reviewRemoval = false)}>Back</button
				><button
					class="button danger"
					disabled={busy}
					onclick={() =>
						accessEditor && changeConnection(accessEditor.connection.id, accessEditor.grant)}
					>{busy ? "Removing…" : "Remove access"}</button
				>
			</div>
		{:else}
			<fieldset class="permission-options">
				<legend>Granted permissions</legend>
				{#each agentPermissions as permission (permission)}
					{#if accessEditor.mailbox[permission]}<label
							><input type="checkbox" bind:checked={accessEditor.grant[permission]} />
							{permissionLabels[permission]}</label
						>{/if}
				{/each}
			</fieldset>
			<p class="dialog-note">You can remove access here. To add it back, reconnect the agent.</p>
			<div class="form-actions">
				<button class="button" onclick={() => (accessEditor = null)}>Cancel</button><button
					class="button primary"
					disabled={!removedPermissions.length}
					onclick={() => (reviewRemoval = true)}>Review changes</button
				>
			</div>
		{/if}
	</Dialog>
{/if}

{#if disconnectTarget}
	<Dialog
		open={true}
		onclose={() => (disconnectTarget = null)}
		preventClose={busy}
		returnFocusTo={() => returnFocusTarget}
		title="Disconnect agent?"
		description="This connection will lose access to all of its inboxes."
	>
		<div class="dialog-context">
			<strong>{disconnectTarget.clientName}</strong><span
				>{disconnectTarget.clientHost} · Connected {formatConnectionDate(
					disconnectTarget.createdAt,
				)} · ID {disconnectTarget.id.slice(0, 8)}</span
			>
		</div>
		{#if disconnectTarget.mailboxes.length}<p>Inboxes affected:</p>
			<ul class="affected-inboxes">
				{#each disconnectTarget.mailboxes as mailbox (mailbox.mailboxId)}<li>
						{mailbox.address}
					</li>{/each}
			</ul>{:else}<p>This connection has no accessible inboxes.</p>{/if}
		<p class="dialog-note">You can reconnect this agent later.</p>
		<div class="form-actions">
			<button class="button" disabled={busy} onclick={() => (disconnectTarget = null)}
				>Cancel</button
			><button
				class="button danger"
				disabled={busy}
				onclick={() => disconnectTarget && changeConnection(disconnectTarget.id)}
				>{busy ? "Disconnecting…" : "Disconnect agent"}</button
			>
		</div>
	</Dialog>
{/if}

<style>
	section {
		border-top: 1px solid var(--color-border);
		padding-block: 24px;
	}
	.section-title {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.section-title h2,
	.connections-heading h3 {
		margin: 0;
		font-size: 1rem;
	}
	.section-description,
	.setup-content p,
	.connection-identity p,
	.copy-help,
	.dialog-note {
		color: var(--color-muted);
		font-size: 13px;
		line-height: 1.5;
	}
	.section-description {
		margin: 8px 0 16px;
	}
	.setup,
	.connection {
		border: 1px solid var(--color-border);
		border-radius: var(--radius-lg);
	}
	.setup {
		margin-bottom: 24px;
		background: var(--color-surface-subtle);
	}
	.setup summary {
		cursor: pointer;
		padding: 14px 16px;
		font-weight: 600;
	}
	.setup-content {
		padding: 0 16px 16px;
	}
	.setup-content p {
		margin: 0 0 12px;
	}
	.setup-actions {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		margin-top: 12px;
	}
	.setup-content .copy-help {
		margin: 10px 0 0;
	}
	.setup-content textarea {
		margin-top: 6px;
	}
	.connections-heading {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 12px;
	}
	.connections-heading span {
		color: var(--color-muted);
		font-size: 12px;
	}
	.connections {
		display: grid;
		gap: 12px;
	}
	.connection {
		overflow: hidden;
		background: var(--color-surface);
	}
	.connection-header,
	.mailbox {
		display: flex;
		align-items: flex-start;
		justify-content: space-between;
		gap: 12px;
		padding: 16px;
	}
	.connection-identity,
	.mailbox-content {
		min-width: 0;
		overflow-wrap: anywhere;
	}
	.connection-identity p {
		margin: 4px 0 0;
	}
	.mailboxes {
		border-top: 1px solid var(--color-border);
	}
	.mailbox + .mailbox {
		border-top: 1px solid var(--color-border);
	}
	.mailbox-content strong {
		font-size: 13px;
	}
	.permissions {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
		margin: 8px 0 0;
		padding: 0;
		list-style: none;
	}
	.permissions li {
		background: var(--color-surface-subtle);
		border: 1px solid var(--color-border);
		border-radius: var(--radius-sm);
		padding: 3px 8px;
		font-size: 12px;
		color: var(--color-muted);
	}
	.disconnect {
		color: var(--color-danger);
	}
	.edit-access,
	.disconnect {
		flex-shrink: 0;
	}
	.empty-inboxes,
	.empty-connections {
		margin: 0;
		padding: 16px;
		color: var(--color-muted);
		font-size: 13px;
	}
	.empty-connections {
		border: 1px dashed var(--color-border);
		border-radius: var(--radius-lg);
	}
	.load-error {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: 8px;
		color: var(--color-danger);
		margin-bottom: 16px;
	}
	.dialog-context {
		display: grid;
		gap: 4px;
		padding: 12px;
		background: var(--color-surface-subtle);
		border-radius: var(--radius-md);
		overflow-wrap: anywhere;
	}
	.dialog-context span {
		color: var(--color-muted);
		font-size: 12px;
	}
	.permission-options {
		display: grid;
		gap: 12px;
		margin: 20px 0 0;
		padding: 0;
		border: 0;
	}
	.permission-options legend {
		margin-bottom: 12px;
		font-weight: 600;
	}
	.permission-options label {
		display: flex;
		align-items: center;
		gap: 8px;
	}
	.affected-inboxes {
		overflow-wrap: anywhere;
	}
	.form-actions {
		margin-top: 20px;
	}
	@media (max-width: 520px) {
		.connection-header,
		.mailbox {
			flex-wrap: wrap;
		}
		.edit-access,
		.disconnect {
			margin-left: auto;
		}
	}
</style>
