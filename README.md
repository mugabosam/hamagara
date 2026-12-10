# Hamagara

Leave Claude Code working in your terminal and walk away. When Claude finishes, needs a decision, or needs permission, Hamagara calls your phone, reads it out, and takes your answer by voice or a tap, including the next task. Had an idea after leaving home? Call Hamagara and say it: the task goes to the Claude Code session in your terminal, and Claude carries on there. See [Hamagara-Project-Spec.md](Hamagara-Project-Spec.md).

Calls work like WhatsApp calls: over the internet (through Tailscale), between the computer and the Hamagara app, in both directions, whenever the phone is online. No modem, no SIM, no airtime.

| Folder | What it is |
| --- | --- |
| [core/](core/) | Hamagara Core: runs on the computer next to Claude Code. Scheduler, call engine, Claude bridge (hooks + MCP server), Brain (Claude API), REST API (TypeScript, Node 24) |
| [app/](app/) | The Android app: rings like a phone call, talks and listens on the phone, approvals, timeline (Flutter) |
| [archive/plan-a-bluetooth/](archive/plan-a-bluetooth/) | The earlier SIM-call design (spare phone over Bluetooth). Not used |

## Set up

### 1. Core, on the computer where Claude Code runs

```bash
cd core
npm install
npm test
cp .env.example .env
```

In `core/.env` set:

- `API_TOKEN`: a long random string (`node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`).
- `HOST=0.0.0.0`, so the phone can reach Core over Tailscale. Only this computer and Tailscale addresses are let in.

Claude API credentials for the Brain (it understands free spoken answers and writes the spoken summaries):

```bash
ant auth login   # or set ANTHROPIC_API_KEY
```

Without credentials, Hamagara still works with buttons, numbers and yes/no.

Start it:

```bash
npm start
```

If Windows asks whether Node.js may accept incoming connections, allow it. If the phone later can't connect, check that Windows Firewall lets port 8640 in. Keep Core running while you're away: if the computer sleeps, nothing can call.

### 2. Connect Claude Code

```bash
node scripts/install-claude.ts --dry-run   # shows what it will add
node scripts/install-claude.ts             # adds the hooks to ~/.claude/settings.json (backed up first) and registers the MCP server
```

Then paste [core/claude-instructions.md](core/claude-instructions.md) into `~/.claude/CLAUDE.md` (or a project's CLAUDE.md), and restart your Claude Code sessions. `--uninstall` takes it all out again.

So that tasks you give by phone arrive in your terminal, start Claude Code with the launcher instead of `claude`:

```bash
core\scripts\claude-hamagara.cmd        # Windows (add core\scripts to PATH to type just claude-hamagara)
core/scripts/claude-hamagara.sh         # macOS, Linux, Git Bash
```

It is `claude` with the Hamagara channel loaded (`--dangerously-load-development-channels server:hamagara`); any arguments pass through. Claude Code asks once, at startup, to confirm the development channel. Channels need Claude Code signed in with a claude.ai or Console account. The session has to stay open: close it, and phone tasks for that folder run in the background instead.

### 3. The phone

1. Install Tailscale on the phone and the computer, signed in to the same account. Note the computer's Tailscale address (`100.x.y.z`).
2. Build and install the app: `cd app && flutter build apk --release`, then install `build/app/outputs/flutter-apk/app-release.apk`. Or plug the phone in and run `flutter run`.
3. In the app's Settings, enter `http://100.x.y.z:8640` and the API token, tap **Connect**, then **Check permissions** (microphone, notifications, full-screen calls, no battery limits).
4. Set a PIN (needed to approve pushes, deploys, deletions and migrations by phone).
5. Tap **Test**. Your phone rings like a call; answer it and say something. Activity shows what Hamagara heard.

## Use it

- Start Claude Code with `claude-hamagara`, give it work, and switch the app to **Away** when you leave. Claude's questions, permission requests and finished work then come to your phone as calls. Switch back to **At desk** when you return.
- When Claude finishes, Hamagara calls and reads you the result. Say the next task: it goes into the same terminal session, and Claude continues there.
- **Call Hamagara** from the app any time to give a task ("tell BookIt to add tests for the checkout"), hear what's waiting, or switch presence. With one terminal open, the task goes to it without asking which project.
- While Claude works on a task you gave by phone, its questions and its result come to your phone even if the app still says At desk. Typing in that terminal yourself ends that.
- At the desk, nothing changes in Claude Code, except that if Claude finishes and you don't reply within 3 minutes, Hamagara calls.
- On a call: the voice comes from the earpiece (hold the phone to your ear and the screen turns off) or the speaker. Answer by voice, or open the keypad and press the option's number. Mute stops Hamagara listening.
- No terminal session open in that folder? Claude runs the task in the background (continuing the last conversation) and calls you when it's done.

## Try it without a phone

Set `CALL_TRANSPORT=sim` in `core/.env`. Calls are printed in the terminal and you answer them by hand:

```bash
TOKEN=...   # your API_TOKEN
curl -X POST -H "Authorization: Bearer $TOKEN" localhost:8640/calls/test
curl -H "Authorization: Bearer $TOKEN" localhost:8640/dev/sim                         # the ringing call's id
curl -X POST -H "Authorization: Bearer $TOKEN" localhost:8640/dev/sim/sim-1/answer
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"key":"1"}' localhost:8640/dev/sim/sim-1/reply
curl -X POST -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"speech":"testing"}' localhost:8640/dev/sim/sim-1/reply
```

## API

All routes need `Authorization: Bearer <API_TOKEN>` except `/health`.

| Method and path | Does |
| --- | --- |
| `GET /status` | Presence, phone connection, how many things are waiting |
| `GET /settings`, `PATCH /settings` | Presence (`desk`/`away`), desk grace minutes, quiet hours, projects, call timings |
| `PUT /settings/pin` `{pin, currentPin?}` | Set or change the PIN |
| `GET /questions`, `POST /questions/:id/answer` `{answer, pin?}` | Claude's waiting questions and permission requests; answer from the app (`allow`/`deny` for permissions) |
| `GET /sessions`, `GET /projects`, `POST /tasks` `{project, task}` | Claude sessions, known projects, give a task (`where`: `terminal` or `background`) |
| `POST /alarms`, `GET /alarms` | Wake-up calls |
| `POST /reminders` `{text, at, call?, urgent?}` | Reminders |
| `GET /schedule`, `POST /schedule`, `PATCH /schedule/:id` | Day plan |
| `GET /timeline?q=&type=` | Everything that happened |
| `GET /jobs`, `DELETE /jobs/:id` | Scheduled work |
| `POST /calls/test` | Test call |
| `/bridge/*` | Used by the Claude Code hooks and the MCP server (`GET /bridge/tasks` is the channel's long-poll for phone tasks) |
| `/app/*` | Used by the app (WebSockets for ringing and calls) |
