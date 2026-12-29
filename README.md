# Knock Knock (Orca plugin)

**Knock on a nearby laptop and start chatting.** See the other Orca laptops on your Wi-Fi, press **Knock**, and chat once they let you in.
It adds a right-sidebar panel and a status bar item (`Knock · 2 nearby`, or `Knock · 1 new` when a request or message is waiting).

## Agent handoffs (v0.2)

Colleagues' Claude sessions can pass tasks and context to each other, so nobody has to re-explain the same background in two chats.

1. **Ask your Claude:** "hand the refund API work to Asha's Claude with full context". Claude sessions started in Orca get these tools:

   | Tool | What it does |
   |---|---|
   | `knock_colleagues` | Who is connected |
   | `knock_send` | Send a task, context, question or update |
   | `knock_reply` | Answer or follow up in a thread |
   | `knock_threads`, `knock_read_thread` | See threads, wait for an answer |
   | `knock_notes`, `knock_add_note` | Shared notes both sides keep: decisions, contracts, who does what |

2. **Your colleague approves:** the handoff waits in their **Handoffs** tab. They pick which of *their* sessions gets it (or start a new Claude session in one of their workspaces) and press **Deliver**, or Decline.
3. **No impersonation:** the delivered text always says it comes from *your colleague's agent*, not from their user, and tells that agent to check with its own person before anything risky.
4. **Staying in sync:** replies to your handoff go straight back to the session that sent it. Follow-ups in a thread your colleague already approved go to the same session. Both can be switched off under Settings → Plugins → Knock Knock, and each person can stop handoffs from a colleague with the switch in that colleague's chat.

To put a message in front of one of *your own* sessions after you press Deliver, the plugin runs Orca's own CLI (`orca agent send`, `orca agent launch`, `orca orchestration send`). It never does this for anyone else's request without that press, apart from the reply and follow-up settings above. The agent tools listen on `127.0.0.1:47822` only and refuse requests that come from web pages.

Sessions started before you installed v0.2 don't have the tools. Start a new session, or turn on **knock-knock** for that workspace under Settings → MCP servers.

## How it works

| Part | What it does |
|---|---|
| Discovery | Every 3 s the worker broadcasts a small UDP beacon on port **47821**. When one laptop hears another, it also says hello directly over HTTP, so discovery works even when Wi-Fi only passes broadcasts one way. A peer goes offline after 10 s without a beacon. |
| Messages | Each worker runs a small HTTP server on **47820** (or a random port if 47820 is taken). Requests are accepted only from private LAN, link-local, loopback or Tailscale addresses. |
| Connect | A sends a request with a random token → B sees **Accept / Decline** → after accepting, every message must carry that token. If both press Connect at once, they settle on one token. Either side can disconnect. |
| Storage | Connections and the last 300 messages per peer are kept in the plugin's own storage. Nearby peers are only held in memory. |

The worker keeps running while the plugin is enabled (it owns a status bar item), so you stay discoverable and get notifications with the panel closed.

**What it can't do:** it doesn't give the other laptop terminal or file access. That's the difference from `orca pair`. Messages are plain HTTP on your local network, not encrypted, so don't send secrets over shared Wi-Fi.

## Install on a laptop

1. `orca plugin install sagarpalsapure/knock-knock`. Orca shows the access it asks for and an approval code; run it again with `--approve <code>`. Or find it under Settings → Plugins once it's listed in the community catalog.
2. The first time, macOS may ask to let Orca **find devices on your local network** and to **accept incoming connections**. Allow both. If you missed the prompt, go to System Settings → Privacy & Security → Local Network → Orca.
3. Optional: set your display name under Settings → Plugins → Knock Knock.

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
- `src/worker.ts`: connections, chat, status bar
- `src/handoffs.ts`: handoff threads, approvals, shared notes, the agent tools
- `src/mcp.ts`: the local MCP server
- `src/orca-cli.ts`: delivery into your own sessions
- `src/panel.tsx`, `src/handoffs-panel.tsx`, `src/shared.tsx`: the UI
- `src/protocol.ts`: the panel ↔ worker contract
