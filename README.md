# Knock Knock (Orca plugin)

**Knock on a nearby laptop and start chatting.** See the other Orca laptops on your Wi-Fi, press **Knock**, and chat once they let you in.
It adds a right-sidebar panel and a status bar item (`Knock · 2 nearby`, or `Knock · 1 new` when a request or message is waiting).

## One inbox, one conversation per colleague

![Home](assets/screenshot-home.png)

Three tabs: **Home**, **Tasks** and **Activity**.

- **Home** is one inbox for the people you're connected to and your channels, newest first, with the last line, the time and an unread count on each row. Filter by **All**, **Unread**, **DMs** or **Channels**, or **Mark all read**. Knock requests sit at the top with **Accept** and **Decline**; people nearby to knock on are at the bottom. Pin a colleague (star) to keep them at the top. The search box looks through chats, handoffs, notes and channels.
- **A conversation** shows everything with that colleague in one timeline: messages, code, files, and every handoff as a message from their agent that you can deliver, reply to or close right there. A **New** line marks where you left off. The message box stays at the bottom: **+** attaches a file, **< >** sends code, the robot asks their agent a question and the rocket hands their agent a task. Cmd+Enter sends. The gear shows the details: encryption, the check code, their agents, shared notes, sharing a session and permissions.
- **Tasks** shows every task handoff, both ways, in To do / In progress / Done. **Group handoff** sends one handoff to several colleagues.
- **Activity** has the daily catch-up and the history of who handed off what.

## Chat, code and files

- **Ticks:** queued, sent (their laptop has it), seen (they opened the chat).
- **Reply, react, edit, delete:** the ... button on a message replies with a quote, adds an emoji reaction, or edits or deletes your own message on both sides.
- **Offline colleagues:** messages, handoffs and replies to someone who is offline wait in an outbox (kept across restarts, up to 7 days) and go out in order the moment their laptop proves it's back. Files aren't queued.
- **Export:** the download button in a chat, thread or channel writes it to Markdown in `~/Downloads/Knock Knock/exports/` and shows it in Finder.
- **Code:** press **< >** in the message box and pick a language; it shows highlighted with its indentation intact.
- **Files:** press **+** in the message box and enter a path (in Finder, select the file and press ⌥⌘C to copy its path). Up to 8 MB per send. Received files land in `~/Downloads/Knock Knock/<colleague>/`; **Show in Finder** opens the folder. Nothing is ever opened or run automatically.
- **Encrypted:** when both laptops run 0.4 or later, every message, handoff, note and file is encrypted (AES-256-GCM) as well as signed. The conversation details say **End-to-end encrypted**. With a colleague still on 0.3 it falls back to signed-only and says so, and files are refused until they update.

## Agent handoffs

Colleagues' Claude sessions can pass tasks, context and files to each other, so nobody has to re-explain the same background in two chats.

1. **Ask your Claude:** "hand the refund API work to Asha's Claude with full context". Claude sessions started in Orca get these tools:

   | Tool | What it does |
   |---|---|
   | `knock_colleagues` | Who is connected |
   | `knock_message` | Send a short plain chat message ("build is fixed"), as if you typed it in the chat |
   | `knock_send` | Send a task, context, question or update to one colleague, several (`"Asha, Ravi"`) or `everyone`, with optional file attachments |
   | `knock_reply` | Answer or follow up in a thread |
   | `knock_threads`, `knock_read_thread` | See threads, wait for an answer |
   | `knock_notes`, `knock_add_note` | Shared notes both sides keep: decisions, contracts, who does what |
   | `knock_history` | Who handed off what, and what happened to it |
   | `knock_progress` | Move a task you were handed to To do / In progress / Done, with a note; it moves on both boards |
   | `knock_send_diff` | Send your uncommitted changes (tracked files, up to 1 MB) as a handoff |
   | `knock_share_context` | Share a summary of what this session is doing, plus repo, branch and changed files |
   | `knock_ask_team`, `knock_team_answers` | Ask every connected colleague one question, then see who answered and what they said |
   | `knock_request_review` | Ask one or more colleagues to review your uncommitted changes; comments come back in the thread |

2. **Your colleague approves:** the handoff shows up as a card in their chat with you. They pick which of *their* sessions gets it (or start a new Claude session in one of their workspaces) and press **Deliver to my agent**, or Decline.
3. **No impersonation:** the delivered text, including replies, always says it comes from *your colleague's agent*, not from their user, and tells that agent to check with its own person before anything risky.
4. **Group handoffs:** one send can go to several colleagues. Each gets their own thread and approves on their own; their agent is told who else got it so they can coordinate. In the panel: **Chats → Handoff to several colleagues**, tick the colleagues (or **Everyone**). Each card then appears in that colleague's own chat.
5. **History:** the **History** tab lists every handoff sent and received, deliveries, declines, replies and files, filterable by colleague. Double-click a row to open its thread.
6. **Diffs:** attach your uncommitted changes from one of your worktrees in the handoff form (or let Claude use `knock_send_diff`). Your colleague sees the diff on the card and can press **Apply** to run `git apply --3way` in one of *their* worktrees. Nothing is applied without that press.
7. **Progress board:** when a task reaches their agent, it's told to report progress with `knock_progress`. You both see the card move across the **Board**, and you get a notification when it's done.
8. **Templates:** start a handoff from Code review, Bug report, Take over a task, Quick question or Status update, or save your own.
9. **Snooze:** put a handoff off for 1 hour, 3 hours or until 9:00 tomorrow; it comes back with a notification.
10. **Share a session's context:** in a colleague's chat, **Share a session's context** asks one of *your* sessions to write a briefing and send it with `knock_share_context`.
11. **Auto-answer (off by default):** per colleague, let their agent's *questions* go straight to one of your sessions. That session is told to answer only from what it knows and not to change anything. Tasks always wait for your press.
12. **When my agent finishes:** in a colleague's chat settings, pick one of your sessions under **When my agent finishes**. As soon as it stops working, it's asked to write a briefing and send it to that colleague. It shows under **Coming up** until then.
13. **Review requests:** the branch button in the chat composer opens a review handoff with your diff attached (or let Claude use `knock_request_review`).
14. **Due dates and filters:** give a task a due date on the **Board** (today, tomorrow or Friday at 18:00). Filter the board to tasks for you, for others, or overdue. You get one notification when a task falls due.
15. **Staying in sync:** replies to your handoff go straight back to the session that sent it. Follow-ups in a thread your colleague already approved go to the same session. Both can be switched off under Settings → Plugins → Knock Knock, and each person can stop handoffs from a colleague under **Settings** at the bottom of that colleague's chat.

To put a message in front of one of *your own* sessions after you press Deliver, the plugin runs Orca's own CLI (`orca agent send`, `orca agent launch`, `orca orchestration send`). It never does this for anyone else's request without that press, apart from the reply and follow-up settings above. The agent tools listen on `127.0.0.1:47822` only and refuse requests that come from web pages.

Sessions started before you installed the plugin don't have the tools. Start a new session, or turn on **knock-knock** for that workspace under Settings → MCP servers.

## Status, pausing, channels and the daily digest

- **Status and pausing:** set a short status ("On the refunds release") that colleagues see next to your name. **Pause notifications** (for an hour, or until you resume) holds your notifications back and tells colleagues and their agents; everything still collects in the panel.
- **Live agent status (opt-in):** share which of your agents are working (session titles only). Colleagues see it in your chat; their agents see it in `knock_colleagues`.
- **Collision warnings (opt-in):** share which files you have uncommitted changes in. When you and a colleague both change the same file in the same repo, you both get a heads-up, with **Message them** and **Share my diff** right on it. Repos are matched by a hash of the remote URL; the URL isn't sent.
- **Channels:** press **New channel** for a group chat with colleagues you're connected to. Your laptop is the hub: members send to you and you pass messages on, so members only need a connection with you. Every hop is a signed, encrypted call between two connected laptops; the channel says who the hub is.
- **Notifications:** the title says who it's from and the body is one short line. A burst from the same person becomes one notification. Under **Notifications** in the panel, choose **Everything** or **Only handoffs and mentions**, and set quiet hours.
- **Reminders:** open a chat message's actions and pick **Remind me in 1 hour** or **Tomorrow 9:00**. Reminders wait under **Coming up** in Activity.
- **@mentions:** in a channel, `@first-name`, `@fullname` or `@here` highlights the message and notifies that person, even when they only want important notifications.
- **Daily digest:** once a day after 9:00, a summary of what's waiting, what got done for you and the last 24 hours. After 18:00, an end-of-day summary: what you sent and got today, what got finished, what's still with others, and anything past due (Settings → Plugins → Knock Knock turns both off).
- **Auto-clean:** set **retention days** in the plugin settings to delete chat messages, closed handoffs, history and channel messages older than that. 0 (the default) keeps everything. Received files are never deleted.

All of these need Knock Knock 0.5 on both sides; with someone on 0.4 the chat says which features need an update.

## How it works

| Part | What it does |
|---|---|
| Discovery | Every 3 s the worker broadcasts a small UDP beacon on port **47821**. When one laptop hears another, it also says hello directly over HTTP, so discovery works even when Wi-Fi only passes broadcasts one way. A peer goes offline after 10 s without a beacon. |
| Messages | Each worker runs a small HTTP server on **47820** (or a random port if 47820 is taken). Requests are accepted only from private LAN, link-local, loopback or Tailscale addresses. |
| Knock | A sends an X25519 public key → B sees **Accept / Decline** → accepting sends B's public key back, and both derive the same link key. The key itself never crosses the network. Both panels show a six-digit code from it; if the codes match, nobody sat in the middle. If both press Knock at once, they end up with one key. Either side can disconnect. |
| Encryption | From 0.4, request and answer bodies are sealed with AES-256-GCM under a key derived from the link key, bound to the request's nonce, and the signature covers the sealed body. Once a colleague has sent encrypted, plaintext from them is refused, so the link can't be quietly downgraded. |
| Signing | Every request after the knock (messages, handoffs, notes, accept, disconnect) is signed with HMAC-SHA256 over the method, path, both ids, the address it was sent to, a timestamp, a one-time nonce and the body. Every answer is signed back. Unsigned, replayed, relayed or stale (±5 min) requests get 401. |
| Addresses | Beacons and hellos are only hints. A connected colleague's address, name and state never change because of one: a new address has to answer a signed challenge first, and a restarted laptop proves its new port with a signed request. A device that uses a colleague's id without the key is ignored, and you get a notification. |
| Storage | Connections, the last 300 messages per peer, threads and the last 2,000 history events are kept in the plugin's own storage. Received files go to `~/Downloads/Knock Knock/`. Nearby peers are only held in memory. |

The worker keeps running while the plugin is enabled (it owns a status bar item), so you stay discoverable and get notifications with the panel closed.

**What it can't do:** it doesn't give the other laptop terminal or file access; files only move when someone sends them. That's the difference from `orca pair`. Between two 0.4 laptops nobody else on the Wi-Fi can read or change what you send; with a 0.3 colleague messages are signed but readable, so update both sides before sending anything sensitive.

**Upgrading from 0.4:** nothing to do; the 0.5 features switch on as soon as the colleague runs 0.5 too. **From 0.3:** nothing to do; connections stay and become encrypted once both sides run 0.4. **From 0.1 or 0.2:** 0.3 changed the protocol. Old connections are removed and the panel asks you to knock again; both laptops need 0.3. Peers on an older version show **Needs update**.

## Install on a laptop

Needs Orca 1.4.276 or newer.

1. In a terminal, run:
   ```
   orca plugin install sagarpalsapure/knock-knock
   ```
   Orca lists the access it asks for (its own storage, its own settings, notifications) and prints an approval code. Run the same command again with `--approve <code>` added.
   If `orca` isn't found, use `/Applications/Orca.app/Contents/Resources/bin/orca`. Once it's in the community catalog, you can also install it from Settings → Plugins.
2. If macOS asks whether Orca can **find devices on your local network** or **accept incoming connections**, click **Allow** for both. If you missed the prompt, go to System Settings → Privacy & Security → Local Network → Orca.
3. Optional: set your name under Settings → Plugins → Knock Knock → Display name.
4. Open the **Knock Knock** panel in the right sidebar. Colleagues on the same Wi-Fi show up within a few seconds. Press **Knock**, or accept theirs. Faster: under **Connect by address or invite code**, press **Create invite code** and send the code to a colleague; when they paste it in the same box, you're connected without pressing Accept. A code works once and expires after an hour.
5. Check that the six-digit code on your screen matches the one on theirs.
6. To let your Claude sessions pass tasks to each other, start a new Claude session in Orca. It gets the `knock_*` tools.

Everyone who wants to connect needs Knock Knock 0.3 or later; encryption and files need 0.4 on both sides, and the 0.5 features (ticks, reactions, channels, board sync, diffs, status) need 0.5 on both sides.

## When peers don't show up

- Both laptops must be on the same network, with Knock Knock enabled on both.
- Office and guest Wi-Fi often isolate devices from each other. A phone hotspot gets around this.
- **Working from home:** if both laptops run Tailscale, Knock Knock asks the Tailscale CLI who is on your tailnet and says hello to each one directly, so colleagues show up with a "Tailscale" label. Nothing to set up.
- Use **Connect by address or invite code**, and enter the address the other laptop's panel shows (for example `192.168.1.20:47820`) or an invite code they made.
- If the panel says **Another copy of Knock Knock is running**, you have both the store version and a dev copy enabled. Disable one in Settings → Plugins, or your agents see every `knock_*` tool twice.

## Develop

```bash
npm install                      # TypeScript + Node types, for type-checking only
npx tsc -p .                     # type-check
orca plugin test . --json        # panel tests + two real workers talking over the network
orca plugin check . --json       # render check
orca plugin dev watch . --check  # live reload in Orca
node tools/fake-peer.ts "Asha"   # a pretend friend that accepts requests and echoes messages
node tools/fake-peer.ts "Asha" --ask   # ...that also asks you to connect
node tools/fake-peer.ts "Asha" --handoff   # ...that sends you a handoff once connected and answers yours
node tools/fake-peer.ts "Asha" --ask --demo   # ...with a sample conversation, status, a file and handoffs
```

Files:
- `src/lan.ts`: discovery and HTTP, plain Node
- `src/secure.ts`: key exchange, link keys, signing and encryption
- `src/files.ts`: reading files to send, saving received ones
- `src/worker.ts`: connections, chat, status bar
- `src/handoffs.ts`: handoff threads, approvals, shared notes, the agent tools
- `src/mcp.ts`: the local MCP server
- `src/orca-cli.ts`: delivery into your own sessions, the agent and worktree lists
- `src/outbox.ts`: the offline queue
- `src/presence.ts`: status, focus, shared agents and collision warnings
- `src/gitops.ts`: diffs, `git apply`, uncommitted files per repo
- `src/rooms.ts`, `src/rooms-panel.tsx`: channels
- `src/archive.ts`: search, Markdown export, the daily digest, auto-clean
- `src/panel.tsx`, `src/handoffs-panel.tsx`, `src/shared.tsx`: the UI
- `src/protocol.ts`: the panel ↔ worker contract
