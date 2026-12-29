# Knock Knock (Orca plugin)

**Knock on a nearby laptop and start chatting.** See the other Orca laptops on your Wi-Fi, press **Knock**, and chat once they let you in.
It adds a right-sidebar panel and a status bar item (`Knock · 2 nearby`, or `Knock · 1 new` when a request or message is waiting).

## One conversation per colleague

The **Chats** tab lists the colleagues you're connected to (latest message, unread count, and a badge when a handoff is waiting), with people nearby to knock on below. Open a colleague to see everything with them in one timeline: messages, code, files, and every handoff as a card you can deliver, reply to or close right there. The composer switches between **Message**, **Code** and **Handoff to their agent**, and the upload button sends a file.

## Chat, code and files

- **Code:** press **Code** in the composer and pick a language; it shows highlighted with its indentation intact.
- **Files:** press the upload button in the composer and enter a path (in Finder, select the file and press ⌥⌘C to copy its path). Up to 8 MB per send. Received files land in `~/Downloads/Knock Knock/<colleague>/`; **Show in Finder** opens the folder. Nothing is ever opened or run automatically.
- **Encrypted:** when both laptops run 0.4 or later, every message, handoff, note and file is encrypted (AES-256-GCM) as well as signed. The chat shows **🔒 Encrypted**. With a colleague still on 0.3 it falls back to signed-only and says so, and files are refused until they update.

## Agent handoffs

Colleagues' Claude sessions can pass tasks, context and files to each other, so nobody has to re-explain the same background in two chats.

1. **Ask your Claude:** "hand the refund API work to Asha's Claude with full context". Claude sessions started in Orca get these tools:

   | Tool | What it does |
   |---|---|
   | `knock_colleagues` | Who is connected |
   | `knock_send` | Send a task, context, question or update to one colleague, several (`"Asha, Ravi"`) or `everyone`, with optional file attachments |
   | `knock_reply` | Answer or follow up in a thread |
   | `knock_threads`, `knock_read_thread` | See threads, wait for an answer |
   | `knock_notes`, `knock_add_note` | Shared notes both sides keep: decisions, contracts, who does what |
   | `knock_history` | Who handed off what, and what happened to it |

2. **Your colleague approves:** the handoff shows up as a card in their chat with you. They pick which of *their* sessions gets it (or start a new Claude session in one of their workspaces) and press **Deliver to my agent**, or Decline.
3. **No impersonation:** the delivered text, including replies, always says it comes from *your colleague's agent*, not from their user, and tells that agent to check with its own person before anything risky.
4. **Group handoffs:** one send can go to several colleagues. Each gets their own thread and approves on their own; their agent is told who else got it so they can coordinate. In the panel: **Chats → Handoff to several colleagues**, tick the colleagues (or **Everyone**). Each card then appears in that colleague's own chat.
5. **History:** the **History** tab lists every handoff sent and received, deliveries, declines, replies and files, filterable by colleague. Double-click a row to open its thread.
6. **Staying in sync:** replies to your handoff go straight back to the session that sent it. Follow-ups in a thread your colleague already approved go to the same session. Both can be switched off under Settings → Plugins → Knock Knock, and each person can stop handoffs from a colleague under **Settings** at the bottom of that colleague's chat.

To put a message in front of one of *your own* sessions after you press Deliver, the plugin runs Orca's own CLI (`orca agent send`, `orca agent launch`, `orca orchestration send`). It never does this for anyone else's request without that press, apart from the reply and follow-up settings above. The agent tools listen on `127.0.0.1:47822` only and refuse requests that come from web pages.

Sessions started before you installed the plugin don't have the tools. Start a new session, or turn on **knock-knock** for that workspace under Settings → MCP servers.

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

**Upgrading from 0.3:** nothing to do; connections stay and become encrypted once both sides run 0.4. **From 0.1 or 0.2:** 0.3 changed the protocol. Old connections are removed and the panel asks you to knock again; both laptops need 0.3. Peers on an older version show **Needs update**.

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
4. Open the **Knock Knock** panel in the right sidebar. Colleagues on the same Wi-Fi show up within a few seconds. Press **Knock**, or accept theirs.
5. Check that the six-digit code on your screen matches the one on theirs.
6. To let your Claude sessions pass tasks to each other, start a new Claude session in Orca. It gets the `knock_*` tools.

Everyone who wants to connect needs Knock Knock 0.3 or later; encryption and files need 0.4 on both sides.

## When peers don't show up

- Both laptops must be on the same network, with Knock Knock enabled on both.
- Office and guest Wi-Fi often isolate devices from each other. A phone hotspot or Tailscale gets around this.
- Use **Not showing up? → Connect by IP**, and enter the address the other laptop's panel shows (for example `192.168.1.20:47820`).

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
```

Files:
- `src/lan.ts`: discovery and HTTP, plain Node
- `src/secure.ts`: key exchange, link keys, signing and encryption
- `src/files.ts`: reading files to send, saving received ones
- `src/worker.ts`: connections, chat, status bar
- `src/handoffs.ts`: handoff threads, approvals, shared notes, the agent tools
- `src/mcp.ts`: the local MCP server
- `src/orca-cli.ts`: delivery into your own sessions
- `src/panel.tsx`, `src/handoffs-panel.tsx`, `src/shared.tsx`: the UI
- `src/protocol.ts`: the panel ↔ worker contract
