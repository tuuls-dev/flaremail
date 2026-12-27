# Flaremail

**Your team’s mail, on your Cloudflare infrastructure.**

Flaremail is a self-hosted webmail application for personal and shared inboxes across multiple organizations. It combines a Svelte interface, a Cloudflare Workers backend, and Turso storage—with native Cloudflare email sending and receiving, rather than a mail server to maintain.

One installation can serve several organizations and domains. People sign in with one identity; organization membership and explicit mailbox grants determine which inboxes they can read and send from.

[Get started](#get-started) · [How it works](#how-it-works) · [Connect agents](#connect-agents) · [Deploy](#deploy) · [Documentation](#documentation)

## What’s inside

- **An inbox built around conversations.** Search sender, subject, and message text; organize mail with stars, labels, archive, and trash; use bulk actions and undo for archive/trash.
- **Personal and shared mailboxes.** Grant active organization members access to read and send. Shared mailboxes share read, star, folder, and label state; drafts stay private to their author.
- **A full composer.** Rich text, attachments, Cc/Bcc, replies, reply-all, and forwarding, with saved drafts, conflict detection across tabs, attachment previews, and bulk draft send or discard.
- **Organization administration.** Manage domains, mailboxes, memberships, roles, and password resets without treating administrative authority as automatic inbox access.
- **Keyboard-friendly webmail.** Responsive layouts, light and dark themes, shortcut help, and a reading pane on larger screens.
- **Scoped agent connections.** Connect a remote MCP client with OAuth, then grant per-inbox read, draft, send, reply, and reply-all permissions. Agents can search and read mail without marking it read, manage drafts and attachments, and deliver mail only when those outbound permissions are granted.
- **Deliberate mail handling.** Duplicate inbound deliveries are deduplicated. Send attempts use persistent reservations and idempotency keys; ambiguous provider outcomes are held for operator review.
- **Isolated message rendering.** Incoming HTML is sanitized on the server and in the browser, displayed in a sandboxed iframe, and kept from loading remote images until the reader allows them.

Flaremail is a webmail application, not an SMTP/IMAP server or a frontend for an existing mail provider. Real delivery requires your own Cloudflare and domain configuration. The default `SEND_MODE=simulate` saves Sent messages **without sending external email**.

## How it works

```mermaid
flowchart LR
    Browser["Svelte webmail"] -->|"Same-origin CBOR RPC"| App["Hono application Worker"]
    App --> Database[("Turso / libSQL")]
    App -->|"Native EMAIL binding"| Sending["Cloudflare Email Sending"]
    Routing["Cloudflare Email Routing"] -->|"Native email event"| App
```

The application Worker serves the browser assets and API, receives inbound mail directly from Cloudflare Email Routing, and can expose a remote MCP endpoint at `/mcp`. Turso stores metadata, drafts, raw MIME, attachments, and agent connections, with binary content split into 256 KiB chunks. MCP OAuth state uses a dedicated Workers KV namespace. No separate object store is required.

| Layer       | Technology                                             |
| ----------- | ------------------------------------------------------ |
| Interface   | Svelte 5, Vite, Tiptap, Bits UI                        |
| Application | Cloudflare Workers, Hono, TypeScript                   |
| Data        | Turso Cloud through the libSQL web client              |
| Contracts   | Shared Zod schemas, JSON-RPC 2.0 over CBOR             |
| Mail        | Cloudflare Email Sending and Email Routing, PostalMime |
| Tooling     | Bun workspaces, Oxlint, Oxfmt                          |

Local development runs the same application Worker and database client as production. Sending is simulated by configuration, not by replacing the application API with mocks.

## Get started

### 1. Prepare your environment

You’ll need [Bun 1.4.4](https://bun.com/docs/installation), Node.js 22.19 or later, and a dedicated **Turso Cloud development database** with an auth token. The Cloudflare CLI (`cf`) loads [`frontend/cloudflare.config.ts`](frontend/cloudflare.config.ts) on Node.js and does not support running that file under Bun. Local development still connects to Turso Cloud; it does not start an on-disk database. Cloudflare mail configuration is only needed when you’re ready for real delivery.

```sh
git clone https://github.com/tuuls-dev/flaremail.git
cd flaremail
bun install --frozen-lockfile
cp .dev.vars.example .dev.vars
```

Edit the root `.dev.vars`:

```dotenv
TURSO_DATABASE_URL=libsql://your-development-database.turso.io
TURSO_AUTH_TOKEN=your-development-database-token
```

This file is ignored by Git. If you already have `backend/.dev.vars`, move it to the repository root. Use a separate database and token for production.

### 2. Start the app

Run all commands from the repository root:

```sh
bun --env-file=.dev.vars run dev
```

This applies pending migrations, then starts the frontend and Worker together at **http://127.0.0.1:5173**.

The Vite/Workers runtime loads the root `.dev.vars` automatically. The explicit `--env-file` also gives the Bun migration script those credentials. Use the same flag for other development database commands unless you have already exported the intended variables.

### 3. Set up your first inbox

1. Open `/instance/setup` and create the instance administrator. Passwords must be 12–128 characters.
2. In administration, create an organization and add a domain, such as `example.com` for a simulated walkthrough.
3. Mark the domain ready for the walkthrough. For real mail, complete its DNS and Cloudflare setup first; the readiness flag does not verify those settings.
4. Create a mailbox, such as `hello@example.com`.
5. Open the mailbox’s **Access** dialog and grant yourself access. Creating a mailbox does not grant access automatically, even to an instance administrator.

With the local app running, use the Cloudflare email simulator to deliver five sample conversations to the Worker's `email()` handler.

```sh
SEED_MAILBOX=hello@example.com bun demo:seed
```

Replace the address with your configured mailbox. You can now read, search, compose, and send simulated messages without delivering mail externally.

## Configuration

| Setting              | Purpose                                                                                                               |
| -------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `TURSO_DATABASE_URL` | Required Worker secret and database script environment variable. Use the libSQL URL of your database.                 |
| `TURSO_AUTH_TOKEN`   | Required Worker secret and database script environment variable. Use a database-scoped token.                         |
| `APP_ORIGIN`         | Optional exact origin for deployments that need an additional allowed origin. An empty value uses the request origin. |
| `SEND_MODE`          | `simulate` stores a Sent copy without external delivery; `live` calls the native email binding.                       |
| `EMAIL`              | Worker `sendEmail` binding, already declared in [`frontend/cloudflare.config.ts`](frontend/cloudflare.config.ts).     |
| `MCP_ORIGIN`         | Exact public origin for the MCP endpoint, such as `https://mail.example.com`. Required together with `OAUTH_KV`.      |
| `OAUTH_KV`           | Workers KV binding for MCP OAuth state. Required together with `MCP_ORIGIN`.                                          |

Application defaults live in [`frontend/cloudflare.config.ts`](frontend/cloudflare.config.ts). Put development secrets in the root `.dev.vars` and supply production secrets through the deployment path you choose. The MCP endpoint stays disabled unless both `MCP_ORIGIN` and `OAUTH_KV` are set, and `MCP_ORIGIN` must match the request origin.

## Connect agents

Connect any client that supports remote MCP over [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports#streamable-http) with [OAuth](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization). Each connection gets access only to the inboxes and actions you select. Agents can search and read mail without marking it as read, save drafts with attachments, and deliver mail if you grant Send, Reply, or Reply All. These are separate permissions for each inbox and are off for existing connections until you reconnect and grant them.

### Ask your agent to connect

In **Account settings → Agent connections**, click **Copy setup prompt** and paste it into the agent you want to connect. It includes your instance's MCP server URL. You can also copy the prompt below and replace the example URL.

```text
Help me connect Flaremail to this agent.

MCP server URL: https://mail.example.com/mcp
Transport: Streamable HTTP. Authentication: OAuth.

Add this as a custom remote MCP server if you can. If I need to configure it myself, show me the steps for this client. If custom remote MCP with OAuth isn't supported, tell me what is missing.

When Flaremail asks for consent, let me sign in and choose which inboxes and permissions to grant. Once connected, call listInboxes and report the available inboxes and permissions. Don't read messages, create drafts, send email, or reply during setup.
```

To change access later, use **Agent connections** to reduce permissions or revoke a connection. To add permissions, reconnect and approve the new access. Revocation blocks future calls but does not remove data the client already received.

### Read mail and save drafts over MCP

- **List inboxes:** Call `listInboxes` to see the addresses and permissions granted to this connection.
- **Search:** Call `searchMail` with `mailboxId`, optional `search` text, `folder` (`all`, `inbox`, `sent`, or `archive`), and `offset`. Follow `nextOffset` until it is null. Trash is not searchable over MCP.
- **Read:** Call `readThread` with `mailboxId` and `threadId`. Reading does not mark messages as read. For a long message, pass its local ID as `messageId` and follow `nextTextOffset` as `textOffset`.
- **Create a draft:** Call `createDraft` with `mailboxId`, recipients, `subject`, and plain `text`. For a reply draft, also pass the received message's local ID as `replyToId`.
- **Update a draft:** Call `updateDraft` with the draft ID, last known `version`, and the replacement recipients, subject, and text. Only drafts created by this connection can be changed.

### Send and reply over MCP

- **Send:** Use `sendMail` with an inbox that has **Send** permission. Pass `to`, optional `cc` and `bcc`, `subject`, and plain `text`.
- **Reply:** Use `replyToMessage` with **Reply** permission and pass the received message's local ID as `replyToId` and the reply as plain `text`. Flaremail sends to Reply-To or the sender.
- **Reply All:** Use `replyAllToMessage` with **Reply All** permission and the same inputs as a reply. Flaremail also includes the original visible To and Cc recipients, excluding the sending inbox and duplicates. It never adds Bcc recipients.
- **Send a draft:** Use `sendDraft` with the draft ID, latest version, and `mode` (`send`, `reply`, or `replyAll`). It requires **Draft** and the matching outbound permission. The draft must have been created by this connection. For reply modes, put the reply address in To and any additional visible recipients in Cc, with none in Bcc. Saved attachments are included.

All four tools require `mailboxId` and a UUID `idempotencyKey`. If a request times out or returns `pending`, reuse the same key and inputs to check its outcome without sending again. If the outcome is `unknown`, check delivery logs before attempting a new send. You can still review and send drafts yourself in webmail.

### Use attachments over MCP

- **Read:** `readThread` reports each message's attachment count. Pass its local message ID to `listMessageAttachments`, following `nextOffset` until it is null. To retrieve a file, start `readAttachmentChunk` at index 0 and follow `nextIndex` until null. Base64-decode each response separately and concatenate the bytes.
- **Upload:** Create a draft, then call `beginDraftAttachment` with the filename and total size in bytes. Use the returned upload ID and chunk size to send zero-based chunks with `uploadDraftAttachmentChunk`. Encode each chunk separately as base64; only the last may be shorter. For an empty file, skip the chunk calls. Call `finishDraftAttachment` with the draft's last known version to make the file visible in webmail.
- **Reuse:** With both read and draft permissions, call `copyAttachmentToDraft` to copy a message attachment into a draft made by the same connection in that inbox. Copying and finalizing an upload both return the new draft version; use it for the next draft edit.

Existing read and draft grants include attachments. Transfers use tool data, not a client-specific file picker or a public download link. The normal encoded email size limit applies to both MCP and webmail.

### Enable the MCP endpoint

If the MCP server URL is missing, an instance operator needs to enable it. To get help from a coding agent with access to this repository, copy this prompt:

```text
Help me enable Flaremail's MCP endpoint on my Cloudflare deployment. Inspect the repository and identify the target Worker and public HTTPS origin. Use cf, if installed, for Cloudflare account and KV tasks; use the repository's existing cf deployment workflow. Help me apply the database migrations, configure a dedicated OAUTH_KV binding and set MCP_ORIGIN to the public origin in frontend/cloudflare.config.ts. Confirm the target environment before changing a deployment or database. After deployment, give me the MCP URL and verify that it advertises OAuth.
```

1. Run the database migrations for the deployment, including the agent connections and outbound permissions migrations, before deploying the Worker.
2. Create a [Workers KV namespace](https://developers.cloudflare.com/kv/get-started/) for OAuth state, for example with `cf kv namespaces create --title flaremail-oauth`. Add its ID and the exact public origin where users sign in to [`frontend/cloudflare.config.ts`](frontend/cloudflare.config.ts):

   ```ts
   env: {
     // Keep the existing EMAIL, APP_ORIGIN, SEND_MODE, and Turso bindings.
     OAUTH_KV: bindings.kv({ id: "<your-kv-namespace-id>" }),
     MCP_ORIGIN: bindings.text("https://mail.example.com"),
   }
   ```

   Use a separate namespace for development. The endpoint is disabled unless both settings are present. Remote clients need an HTTPS URL; loopback HTTP is supported for local testing. After changing bindings, run `bun run types`.

3. Deploy through the existing [deployment workflow](#deploy), then copy the setup prompt from **Account settings → Agent connections**.

### Code Mode

Use the same MCP URL and OAuth connection. A client that supports [using MCP tools in Code Mode](https://developers.cloudflare.com/agents/tools/codemode/mcp/) can compose the typed tools in its own runtime. For example, it can call `listInboxes`, `searchMail`, and `readThread` to prepare a digest. Clients without Code Mode can call the same tools directly. Flaremail does not run agent code or require a separate execution endpoint.

## Development

| Command                                       | What it does                                                                                         |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `bun --env-file=.dev.vars run dev`            | Apply migrations and start the one-port development app.                                             |
| `bun dev:app`                                 | Start Vite/Workers without applying migrations.                                                      |
| `bun --env-file=.dev.vars run db:migrate`     | Apply pending, checksum-verified Migratrom migrations.                                               |
| `bun lint`                                    | Run linting, formatting checks, import-boundary checks, TypeScript, and Svelte checks.               |
| `bun check`                                   | Run import-boundary and type checks.                                                                 |
| `bun test`                                    | Run backend and frontend-source tests.                                                               |
| `bun run test:runtime`                        | Run read-only protocol smoke checks against the running app.                                         |
| `bun run build`                               | Build browser assets and the application Worker.                                                     |
| `bun run types`                               | Regenerate Worker types after configuration changes.                                                 |
| `bun --env-file=.dev.vars run db:maintenance` | Remove expired sessions/login counters and old unreferenced uploads; mark interrupted sends unknown. |

Integration tests use isolated in-memory libSQL fixtures, not your configured cloud database. Browser verification scenarios are documented in the [end-to-end checklist](frontend/tests/e2e/README.md).

The first Migratrom run requires an empty database. If you used the previous SQL migration runner, point `.dev.vars` at a new database or explicitly reset a disposable development database.

To **delete all application data** in a disposable development database and reapply migrations:

```sh
NODE_ENV=development bun db:reset
```

The reset command reads the root `.dev.vars` directly and requires a Turso Cloud database hostname containing a `dev` or `development` name segment. After resetting, complete `/instance/setup` again.

### Repository layout

```text
backend/
  contracts/       Shared schemas and RPC types
  docs/            Architecture and operations
  migrations/      Typed Migratrom migrations
  scripts/         Development, database, and maintenance tools
  src/
    modules/       Identity, organizations, domains, mailboxes, mail, agents, audit
    platform/      Database, security, email, and logging adapters
    transport/     RPC dispatch, inbound email, and MCP/OAuth handling
  tests/           Integration fixtures and runtime checks
frontend/
  cloudflare.config.ts  Worker name, bindings, and compatibility settings
  docs/            Experience and interaction design
  src/
    app/           Router and layouts
    components/    Shared UI primitives
    features/      Mail, compose, authentication, administration, settings, agent consent
    sdk/           Typed RPC and attachment client
  tests/e2e/       Browser verification checklist
```

## Deploy

Use **Use this template** on GitHub to start an independent repository, or **Fork** to keep a link to upstream for updates and contributions. The Cloudflare button can also create a repository in your GitHub account. [GitHub template and fork behavior](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-repository-from-a-template)

Before deploying, follow the [production database setup](backend/docs/operations.md#prepare-production) to create your Turso database, apply migrations, and create the first administrator. You’ll also need a Workers Paid account and a domain you control for live mail. [Cloudflare Email Service pricing](https://developers.cloudflare.com/email-service/platform/pricing/)

### Deploy with the Cloudflare CLI

Clone your fork or template copy, then follow the [Cloudflare CLI deployment steps](backend/docs/operations.md#deploy-with-the-cloudflare-cli) to choose a Worker name and upload the Turso secrets with the first deploy.

### Deploy from the Cloudflare dashboard

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tuuls-dev/flaremail)

The button creates a GitHub copy and deploys a Worker in your Cloudflare account. Have the initialized Turso database URL and token ready before you click it. Do not rely on the button to discover bindings from `frontend/cloudflare.config.ts`; set the Turso secrets on the Worker. See the [dashboard deployment steps](backend/docs/operations.md#deploy-from-the-cloudflare-dashboard) for Workers Builds settings and secret placement.

After either deployment, follow the [mail setup guide](backend/docs/operations.md#cloudflare-email) to configure sending, routing, and DNS for your domain and verify delivery to your first mailbox.

### Operational boundaries

- **Messages have a 5 MiB application limit.** Binary storage and transfers use chunking; this does not remove message-size limits.
- **Provider acceptance is not delivery.** Check Cloudflare delivery logs for bounces or later failures. Unknown send outcomes require deliberate operator reconciliation, not an automatic resend.
- **Maintenance is explicit.** Schedule `db:maintenance` against the intended database. It does not delete messages or automatically empty Trash.

## Documentation

- [Architecture and invariants](backend/docs/architecture.md) — authorization, module boundaries, RPC, MCP, storage, and send semantics.
- [Operations](backend/docs/operations.md) — production setup, MCP enablement, email configuration, recovery, and maintenance.
- [Experience design](frontend/docs/experience.md) — layouts, workflows, accessibility, and interaction decisions.
- [Browser verification](frontend/tests/e2e/README.md) — repeatable end-to-end scenarios.

## Contributing and support

Maintained by [tuuls-dev](https://github.com/tuuls-dev). Use [GitHub issues](https://github.com/tuuls-dev/flaremail/issues) for bug reports and feature proposals, and pull requests for changes. Include reproduction steps and relevant logs without credentials or private mail content.

Follow [AGENTS.md](AGENTS.md): use verb-led function names and meaningful variable names, and run `bun lint` frequently. Keep frontend/backend imports behind `@flaremail/contracts`, and add new numbered migrations instead of modifying applied ones. Before submitting, run `bun lint`, `bun test`, and `bun run build`.

## License

Flaremail is licensed under the [GNU Affero General Public License v3.0 only](LICENSE).
