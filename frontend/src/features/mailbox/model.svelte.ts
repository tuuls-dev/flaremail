import type {
	Result,
	MessageSummary,
	Message,
	Label,
	Draft,
	Params,
	Folder,
} from "@flaremail/contracts";
import { query, mutate, describeError, RpcError } from "../../sdk/client";
import { toast } from "svelte-sonner";
import { canSelectDraft, runDraftBatch, type DraftBatch } from "./draft-actions";
export type MailScope = {
	orgId: string;
	mailboxId: string;
	folder: string;
	search: string;
	labelId?: string;
	threadId?: string;
};
const folders = new Set(["inbox", "starred", "sent", "archive", "trash", "all"]);
export class MailboxModel {
	workspace = $state<Result<"workspace.list">>({ organizations: [], mailboxes: [] });
	items = $state<MessageSummary[]>([]);
	messages = $state<Message[]>([]);
	labels = $state<Label[]>([]);
	drafts = $state<Draft[]>([]);
	counts = $state<Result<"mail.counts">>({
		inbox: 0,
		unread: 0,
		drafts: 0,
		starred: 0,
		sent: 0,
		trash: 0,
	});
	total = $state(0);
	offset = $state(0);
	loading = $state(true);
	refreshing = $state(false);
	threadLoading = $state(false);
	errorMessage = $state("");
	threadError = $state("");
	selected = $state<string[]>([]);
	selectedDraftIds = $state<string[]>([]);
	selectableDrafts = $derived(this.drafts.filter(canSelectDraft));
	selectedDrafts = $derived(
		this.selectableDrafts.filter((draft) => this.selectedDraftIds.includes(draft.id)),
	);
	draftBatchRunning = $state(false);
	scope: MailScope | null = null;
	private draftViewVersion = 0;
	private requestVersion = 0;
	private threadVersion = 0;
	private activeController: AbortController | null = null;
	private workspacePromise: Promise<void> | null = null;
	async loadWorkspace() {
		this.workspace = await query("workspace.list", {});
	}
	private async refreshWorkspace() {
		try {
			await this.loadWorkspace();
		} catch (error) {
			this.errorMessage = describeError(error);
		}
	}
	private resetScopeState(scope: MailScope) {
		const changedMailbox = this.scope?.mailboxId !== scope.mailboxId;
		const previousListKey = buildListKey(this.scope);
		const nextListKey = buildListKey(scope);
		const changedList = previousListKey !== nextListKey;
		const changedThread = changedMailbox || this.scope?.threadId !== scope.threadId;
		this.scope = scope;

		if (changedThread) {
			this.threadVersion++;
			this.messages = [];
		}

		if (changedList) {
			this.draftViewVersion++;
			this.offset = 0;
			this.selected = [];
			this.selectedDraftIds = [];
			this.items = [];
		}

		if (changedMailbox) {
			this.drafts = [];
			this.labels = [];
			this.messages = [];
			this.counts = { inbox: 0, unread: 0, drafts: 0, starred: 0, sent: 0, trash: 0 };
		}

		return { changedList, changedThread };
	}
	async openScope(scope: MailScope) {
		const { changedList, changedThread } = this.resetScopeState(scope);

		if (!this.workspacePromise) {
			this.workspacePromise = this.loadWorkspace();
		}

		try {
			await this.workspacePromise;
		} catch (error) {
			this.errorMessage = describeError(error);
			this.loading = false;
			return;
		}

		if (this.scope !== scope) {
			return;
		}

		if (changedThread) {
			void this.loadConversation(scope);
		}

		if (changedList) {
			await this.refreshMailbox(true, false);
		}
	}
	async refreshMailbox(showLoading = false, refreshConversation = true) {
		const scope = this.scope;

		if (!scope) {
			return;
		}

		const requestVersion = ++this.requestVersion;
		this.activeController?.abort();
		const controller = new AbortController();
		this.activeController = controller;
		this.loading ||= showLoading;
		this.refreshing = true;
		this.errorMessage = "";

		try {
			const folder = resolveSearchFolder(scope);
			const listPromise =
				scope.folder === "drafts"
					? Promise.resolve({ items: [], total: 0 })
					: query(
							"mail.list",
							{
								mailboxId: scope.mailboxId,
								folder,
								search: scope.search,
								labelId: scope.labelId,
								offset: this.offset,
							},
							controller.signal,
						);
			const [listResult, counts, labels, drafts] = await Promise.all([
				listPromise,
				query("mail.counts", { mailboxId: scope.mailboxId }, controller.signal),
				query("labels.list", { mailboxId: scope.mailboxId }, controller.signal),
				query("drafts.list", { mailboxId: scope.mailboxId }, controller.signal),
			]);

			if (requestVersion !== this.requestVersion) {
				return;
			}

			this.items = listResult.items;
			this.total = listResult.total;
			this.counts = counts;
			this.labels = labels;
			this.drafts = drafts;
			this.selectedDraftIds = this.selectedDrafts.map((draft) => draft.id);

			await this.refreshOpenConversation(refreshConversation);

			this.selected = this.selected.filter((threadId) =>
				this.items.some((item) => item.threadId === threadId),
			);
		} catch (error) {
			this.handleRefreshError(error, controller.signal);
		} finally {
			if (requestVersion === this.requestVersion) {
				this.loading = false;
				this.refreshing = false;
			}
		}
	}
	private async refreshOpenConversation(shouldRefresh: boolean) {
		if (shouldRefresh && this.scope?.threadId) {
			await this.loadConversation(this.scope, true);
		}
	}
	private isCurrentConversation(version: number, scope: MailScope) {
		return version === this.threadVersion && this.scope === scope;
	}
	private handleRefreshError(error: unknown, signal: AbortSignal) {
		if (signal.aborted) {
			return;
		}

		this.errorMessage = describeError(error);

		if (error instanceof RpcError && error.kind === "FORBIDDEN") {
			this.clearInaccessibleMailbox(this.errorMessage);
		}
	}
	private clearInaccessibleMailbox(message: string) {
		this.threadVersion++;
		this.threadLoading = false;
		this.messages = [];
		this.items = [];
		this.drafts = [];
		this.labels = [];
		this.selected = [];
		this.threadError = message;
		void this.refreshWorkspace();
	}
	async loadConversation(scope: MailScope, preserveMessages = false) {
		const threadVersion = ++this.threadVersion;

		if (!preserveMessages) {
			this.messages = [];
		}

		this.threadError = "";

		if (!scope.threadId) {
			this.threadLoading = false;
			return;
		}

		this.threadLoading = !preserveMessages;

		try {
			const messages = await query("mail.thread", {
				mailboxId: scope.mailboxId,
				threadId: scope.threadId,
			});

			if (!this.isCurrentConversation(threadVersion, scope)) {
				return;
			}

			this.messages = messages;
			await mutate("mail.update", {
				mailboxId: scope.mailboxId,
				threadIds: [scope.threadId],
				unread: false,
			});

			if (this.isCurrentConversation(threadVersion, scope)) {
				this.items = this.items.map((item) =>
					item.threadId === scope.threadId ? Object.assign({}, item, { unread: false }) : item,
				);

				if (!preserveMessages) {
					void this.refreshMailbox(false, false);
				}
			}
		} catch (error) {
			if (this.isCurrentConversation(threadVersion, scope)) {
				this.threadError = describeError(error);
			}
		} finally {
			if (this.isCurrentConversation(threadVersion, scope)) {
				this.threadLoading = false;
			}
		}
	}
	toggleSelection(threadId: string) {
		this.selected = this.selected.includes(threadId)
			? this.selected.filter((selectedId) => selectedId !== threadId)
			: this.selected.concat(threadId);
	}
	selectAll() {
		this.selected =
			this.selected.length === this.items.length ? [] : this.items.map((item) => item.threadId);
	}
	toggleDraftSelection(draft: Draft) {
		if (!canSelectDraft(draft) || this.draftBatchRunning) {
			return;
		}

		this.selectedDraftIds = this.selectedDraftIds.includes(draft.id)
			? this.selectedDraftIds.filter((selectedId) => selectedId !== draft.id)
			: this.selectedDraftIds.concat(draft.id);
	}
	selectAllDrafts() {
		this.selectedDraftIds =
			this.selectedDrafts.length === this.selectableDrafts.length
				? []
				: this.selectableDrafts.map((draft) => draft.id);
	}
	async actOnDraftBatch(batch: DraftBatch) {
		const viewVersion = this.draftViewVersion;
		const isCurrentScope = () =>
			this.scope?.mailboxId === batch.mailboxId &&
			this.scope.folder === "drafts" &&
			viewVersion === this.draftViewVersion;

		if (this.draftBatchRunning || !isCurrentScope()) {
			return runDraftBatch(batch, () => false);
		}

		this.draftBatchRunning = true;
		this.selectedDraftIds = [];

		try {
			const outcomes = await runDraftBatch(batch, isCurrentScope);

			if (this.scope?.mailboxId === batch.mailboxId) {
				const removedIds = new Set(
					outcomes
						.filter((outcome) => outcome.status === "sent" || outcome.status === "discarded")
						.map((outcome) => outcome.id),
				);
				this.drafts = this.drafts.filter((draft) => !removedIds.has(draft.id));
				await this.refreshMailbox(false, false);
			}

			return outcomes;
		} finally {
			this.draftBatchRunning = false;
		}
	}
	async updateThreads(
		threadIds: string[],
		changes: Omit<Params<"mail.update">, "mailboxId" | "threadIds">,
	) {
		const scope = this.scope;

		if (!scope || !threadIds.length) {
			return;
		}

		try {
			const updateResult = await mutate(
				"mail.update",
				Object.assign({ mailboxId: scope.mailboxId, threadIds }, changes),
			);

			if (changes.folder) {
				const notificationMessage = describeFolderMove(changes.folder);
				toast.success(notificationMessage, {
					action: {
						label: "Undo",
						onClick: () => {
							void this.restoreFolders(scope.mailboxId, updateResult.previousFolders);
						},
					},
				});
			}

			if (this.scope?.mailboxId === scope.mailboxId) {
				this.selected = [];
				await this.refreshMailbox();
			}
		} catch (error) {
			toast.error(describeError(error));
		}
	}
	async restoreFolders(mailboxId: string, states: Result<"mail.update">["previousFolders"]) {
		try {
			await mutate("mail.restoreFolders", { mailboxId, states });

			if (this.scope?.mailboxId === mailboxId) {
				await this.refreshMailbox();
			}
		} catch (error) {
			toast.error(describeError(error));
		}
	}
	async applyLabel(threadIds: string[], labelId: string, remove: boolean) {
		if (!this.scope || !threadIds.length) {
			return;
		}

		try {
			await mutate("mail.label", { mailboxId: this.scope.mailboxId, threadIds, labelId, remove });
			await this.refreshMailbox();
		} catch (error) {
			toast.error(describeError(error));
		}
	}
	async changePage(direction: number) {
		const nextOffset = this.offset + direction * 40;
		this.offset = Math.max(0, nextOffset);
		this.selected = [];
		await this.refreshMailbox(true);
	}
	destroy() {
		this.scope = null;
		this.activeController?.abort();
		this.requestVersion++;
		this.threadVersion++;
	}
}

function buildListKey(scope: MailScope | null) {
	if (!scope) {
		return "";
	}

	return JSON.stringify([scope.mailboxId, scope.folder, scope.search, scope.labelId]);
}

function describeFolderMove(folder: string) {
	if (folder === "trash") {
		return "Moved to trash";
	}

	if (folder === "archive") {
		return "Conversation archived";
	}

	return "Moved to inbox";
}

function resolveSearchFolder(scope: MailScope): Folder {
	if (scope.search) {
		return "all";
	}

	return folders.has(scope.folder) ? (scope.folder as Folder) : "inbox";
}
