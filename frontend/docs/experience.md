# Experience design

## People and jobs

These are implementation hypotheses to validate with real users, not claims of completed user research.

| Person         | Job                                        | Primary design constraint                                   |
| -------------- | ------------------------------------------ | ----------------------------------------------------------- |
| Mail user      | Find, understand, and act on conversations | Scanning and triage must stay fast and predictable          |
| Org admin      | Provision the right access                 | Organization context must always be visible                 |
| Instance admin | Operate the installation                   | Global authority must not look like implicit mailbox access |

## Information architecture

Mail, account settings, and administration have separate layouts. Routine inbox work does not compete with infrastructure controls. Organization and mailbox identifiers live in routes so deep links and browser history retain context. The composer fixes its sender mailbox when opened, even if navigation changes behind it.

Administration distinguishes creating a global identity from adding an existing person to an organization. Adding a person does not imply mailbox access. Grant dialogs explicitly state that both reading and sending are permitted.

Account settings include Agent connections. When the MCP endpoint is enabled, the page shows the server URL, a copyable setup prompt, and each connected client. People can remove individual inbox permissions or revoke the connection. Adding permissions requires reconnecting. If MCP is not enabled, the page says new connections are unavailable instead of offering a dead URL.

Agent consent is a separate `/connect-agent` screen. It asks the signed-in user to choose read, draft, send, reply, and reply-all access for each inbox. The copy states that sending and replying deliver real email.

## Visual system

A restrained neutral palette, graphite text, and indigo accent establish hierarchy without dashboard decoration. Color is not the sole indicator of state. Typography, spacing, borders, and alignment communicate grouping. Light and dark themes share semantic tokens.

`variables.css` holds Tailwind-style token names. `bootstrap.css` holds reset and global design-system foundations. Feature styling belongs to the relevant Svelte component. There is no Tailwind or Bootstrap framework dependency.

## Workflows

### Scanning and triage

Desktop uses a persistent sidebar, message list, and reading pane. On smaller screens, list and conversation become separate views. Rows prioritize sender, subject, preview, timestamp, unread state, and attachments. Selection exposes contextual actions. Archive and trash provide Undo. Polling must not steal focus, clear valid selection, or reorder the conversation currently being read.

In Drafts, selection exposes Send selected and Discard selected. Both actions confirm first, skip drafts that cannot be sent, and report per-draft outcomes instead of hiding partial failure.

### Reading

Conversation headers expose sender identity, recipients, time, and useful actions. Secondary details use disclosure rather than permanent clutter. Unsafe HTML never executes. Image controls explain why remote content is initially hidden. Attachments expose filename, type, and size before download. Image and PDF attachments can be previewed in place. A message with more than one attachment also offers a ZIP download of the whole set.

### Composing

The sender address stays visible. Cc/Bcc are progressive disclosure. Formatting is available without turning the editor into a full document application. Saved, saving, unsaved, upload, error, and sending states are explicit.

Files can be added from the picker, by dropping them on the composer, or by pasting them into the editor. Each file shows queued, uploading, saving, or failed progress, with retry and cancel. Closing while files are still transferring warns before the draft is kept. Closing preserves the draft; discarding is separate and confirmed. Network errors preserve content. Competing saves produce a persistent conflict rather than overwriting another tab. Unknown send outcomes do not offer a misleading automatic retry.

### Empty and error states

Differentiate empty inboxes, empty drafts, search misses, missing access, unconfigured domains, and network failures. Each state explains the next useful action. Inline errors remain visible; Sonner supplements them rather than being the only location for critical failures.

## Human interaction details

- Every shortcut has a pointer-accessible equivalent and appears in the shortcut-help Dialog.
- App action shortcuts require Command + Shift on macOS or Ctrl + Shift on Windows/Linux; there are no single-key mailbox shortcuts. Shared definitions drive matching and visible hints. Normal typing, focused-control activation, Escape dismissal, and editor formatting retain their standard behavior.
- Global shortcuts are suppressed while typing or while an overlay owns interaction.
- Send uses Command/Ctrl + Shift + Enter inside the composer only, and is suppressed while busy, locked, or interacting with a nested overlay. Handled events, held-key repeats, and IME composition do not trigger app shortcuts.
- Familiar app combinations take precedence over browser shortcuts where the browser allows interception; some browsers or operating systems reserve these combinations.
- Dialog and Popover use Bits UI primitives for focus, dismissal, and accessibility.
- Focus indicators are visible; controls have accessible names; layout respects reduced motion.
- Context switches cancel or ignore stale responses. Background polling preserves user activity.
- Mobile navigation and full-screen composition prioritize usable touch targets over visual density.
- No fake message counts, provider verification results, or delivery confirmations are displayed.

## Validation scenarios

Walk through first-run setup, organization/domain/mailbox creation, explicit self-grant, sign-in, reading, replying, searching, attachment preview and download, draft bulk actions, and keyboard-only triage. If MCP is enabled, also connect an agent, grant a subset of inbox permissions, reduce a grant, and revoke the connection. Repeat at narrow widths and in dark mode. Test failures by interrupting saves and uploads, expiring sessions, revoking access, and simulating provider uncertainty.
