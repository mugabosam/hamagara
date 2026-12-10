# Hamagara

**A personal voice assistant that calls you when your Claude coding sessions need you**

Working name: *Hamagara* (Kinyarwanda for "call"). Built and maintained by one developer, Sam Mugabo, and self-hosted end to end. Hamagara rings the Hamagara app on your phone over the internet (through Tailscale), so it needs no GSM modem, no spare phone, no SIM airtime, and no paid telephony platform.

---

## 1. The idea in one paragraph

Hamagara is a small server that runs on the same computer as Claude Code. You leave Claude working and walk away. When Claude finishes, Hamagara calls your phone, tells you in a few sentences what was done, and asks for the next task, which you can say out loud. When Claude needs a decision or a permission while you are away, Hamagara calls, reads the question, and takes your answer by voice or by tapping a button. The Claude API understands what you say and writes the spoken summaries. Alarms, reminders and a day plan run on the same call engine, and everything goes into one timeline.

---

## 2. Problems it solves

| Problem | What Hamagara does |
| --- | --- |
| Claude stops and waits for a "yes" while you are away, and work stalls for hours | Calls you, reads the request, and takes your answer by voice or button. Risky actions need your PIN |
| You find out a long task finished only when you come back to the screen | Calls with a short spoken summary and asks what Claude should do next |
| You want Claude to start work while you are out | You call Hamagara from the app and say the task. It reads it back, and once you confirm, Claude starts in that project and calls you when done |
| Phone alarms are easy to ignore and say nothing useful | A call that keeps ringing until you say you're awake, followed by today's plan |
| Day plans live in your head and slip | Reminders before each block, as a notification or, for important ones, a call |

---

## 3. Feature modules

### 3.1 Agent relay (Claude): the core of Hamagara

- **Presence.** One switch in the app: *at my desk* or *away*.
  - At the desk, Claude Code works as usual: permission prompts in the terminal, questions in the chat. If Claude finishes and you don't reply within a few minutes (you probably walked off without switching), Hamagara calls.
  - Away, everything comes to your phone.
- **Done call.** When a Claude session finishes, Hamagara reads a 20–30 second summary written by the Claude API (no code, no paths, never a secret), then asks "Do you want to give it another task?" You say the task, Hamagara reads it back, and once you confirm, it goes into the same Claude Code session in your terminal and Claude continues there. If that terminal is closed, Claude continues the conversation in the background instead (a fork of the session).
- **Question call.** Claude asks through the MCP tool *ask_owner* and keeps working on anything that doesn't depend on the answer. Questions arriving within a minute share one call. Hamagara reads each question and its options; you tap an option, say it ("the second one", "use Postgres"), or answer in your own words, which are read back before they are sent.
- **Permission call.** When Claude needs permission to run a command or edit a file while you are away, the request is held while Hamagara calls you.
- **Task by phone.** Call Hamagara from the app, like a WhatsApp call, and say what you want (for example an idea you had after leaving home). It reads the task back and, once you confirm, sends it to the Claude Code session open in your terminal for that project; with one terminal open, it doesn't ask which project. Claude works on it there, and calls you when it's done or needs you, even if the app still says *at my desk*, until you type in that terminal yourself. With no terminal open, Claude Code runs the task headless in that project folder.
- **Risk levels.**
  - Low (read files, run tests): Claude goes ahead without asking (Claude Code's own allow rules).
  - Medium (edit files, other commands): a spoken "yes" or the Allow button.
  - High (push, deploy, delete recursively, database migrations, force operations): you type your PIN on the call screen. Speech alone never approves these.
- **Missed call rule.** If you don't answer, nothing is approved. The request waits in the app, where you can answer it, and a retry call follows. A held permission goes back to the terminal after 55 minutes.

### 3.2 Alarm and wake-up call

- A call at the alarm time that rings again every few minutes until you answer, up to a limit you set.
- It only counts once you say "I'm awake" or tap the button, so a call answered half asleep doesn't silence it.
- Then it reads your morning brief: today's plan, reminders, and Claude tasks that finished overnight.
- Say "snooze" (or tap Snooze) for ten more minutes.

### 3.3 Day planner

- Plan items with times and importance; they are read in the morning brief.
- Later: an evening planning call, block reminders, slip handling, recurring items.

### 3.4 Note taker (later)

- Call Hamagara and speak a note; it is transcribed by the phone, cleaned up by the Claude API, and filed under a project.
- Voice commands inside a note: "make this a reminder for Friday at 9", "send this to Claude as a task for BookIt".

### 3.5 Reminders and follow-ups

- A notification at the set time. Important reminders call as well and repeat until you confirm.
- Time-based only, never GPS.

### 3.6 Timeline and search

- Every call, approval, answer, reminder and Claude result is one event on a single timeline, with who answered, how (voice, button, app) and when.
- Searchable by text in the app.

---

## 4. How calls reach you

### 4.1 Why not a SIM call

An ordinary Android app can place a cellular call, but Android does not let it put its own audio into the call or hear the other side. A SIM call therefore needs a device that hands the call audio to the computer: a GSM modem, or a spare phone paired over Bluetooth as a hands-free kit (Plan A, below). Both need extra hardware and airtime.

### 4.2 Chosen approach: the Hamagara app, over the internet

The call is a conversation with the Hamagara app, carried as short text messages over the internet:

1. The app keeps one WebSocket open to Core, kept alive by a small foreground-service notification.
2. To call you, Core sends "ring". The phone shows a real full-screen incoming call (also on the lock screen) with its own ringtone.
3. When you answer, the call screen connects to Core. Core sends steps: *say this*, or *ask this* (with buttons, voice, or a PIN pad).
4. The phone speaks with its own text-to-speech, through the earpiece like a normal call (the screen turns off at your ear) or the speaker, listens with its own speech recognition, and sends back what you tapped, typed on the keypad, or said.
5. You can call the other way too: **Call Hamagara** in the app opens the same call screen, to give Claude a task or hear what's waiting.

Only text travels between the phone and Core, so a weak connection is enough, and no audio is processed on the computer.

**Network.** Core runs on the computer next to Claude Code. The phone reaches it through **Tailscale**, a free private network between your own devices, so Core is never exposed to the open internet. Your phone needs mobile data or Wi-Fi to ring; without a connection it can't.

**When the app isn't connected,** calls are retried at the interval you set, and anything waiting stays in the app's "Waiting for you" list.

### 4.3 Plan A (optional, not built further): a spare phone over Bluetooth

If calls must work without mobile data, a spare phone with a second SIM can be paired to an always-on Linux machine as a hands-free kit, driven by Asterisk's *chan_mobile* driver. Only the spare phone needs to be near that machine: your own phone can be anywhere with signal. A first version of this is kept in `archive/plan-a-bluetooth/`, and Core keeps the phone line behind one interface (`CallTransport`) so it could be added back.

---

## 5. System design

### 5.1 Components

| Component | Responsibility |
| --- | --- |
| **Hamagara Core** | Single source of truth: timeline, schedule, questions, approvals, sessions, settings. REST API and WebSockets |
| **Call engine** | Rings the app, runs the conversation (say, ask, read back, confirm), one call at a time |
| **Scheduler** | Persistent job table for alarms, reminders and calls about Claude, with retries, snooze and quiet hours. Survives restarts; reports jobs missed while it was off |
| **Brain** | Claude API: understands free spoken answers, picks which option you meant, turns "tell BookIt to add tests" into a project and a task, and writes the spoken summaries. Simple answers ("yes", "two") are matched locally first |
| **Claude bridge** | Claude Code HTTP hooks and the *hamagara* MCP server |
| **Companion app** | Flutter app for Android: presence switch, incoming-call screen, call screen, "Waiting for you" list, timeline, settings |

### 5.2 How the parts connect

- **Claude Code** sends events to Core through HTTP hooks and the MCP server. Core starts Claude Code headless for tasks given by phone.
- **Core** talks to the **Brain** (Claude API), the **Scheduler** and **SQLite**, and to the **app** through WebSockets over Tailscale.

### 5.3 One call, step by step (question from Claude)

1. Claude calls *ask_owner* with the question and options.
2. Core stores it as a pending question and replies "sent to the owner's phone; keep working". If you are at the desk, it replies "ask in the chat" instead.
3. Questions that arrive within a minute are grouped into one call. The app also gets a notification at once.
4. Core rings the app. You answer: "BookIt asks: which database? 1: Postgres. 2: SQLite."
5. You tap an option, or say it, or say something else. A spoken answer is matched locally, or by the Brain.
6. A free answer is read back ("I'll tell BookIt: use the blue one. Right?") and sent once you confirm.
7. Core marks the question answered. Claude picks the answer up through *get_answers*, at once if it is waiting.
8. The timeline records the question, the answer, and "answered by phone, voice".

### 5.4 Claude integration in detail

- **HTTP hooks** (installed by `core/scripts/install-claude.ts` into your Claude Code user settings):
  - *SessionStart*, *SessionEnd*: track sessions and project folders.
  - *UserPromptSubmit*: you're typing at the desk, so cancel any pending call about that session.
  - *Stop*: Claude finished. Carries Claude's last message, which becomes the spoken summary.
  - *PermissionRequest*: away, the request is held (hook timeout one hour) while Hamagara calls; your answer is returned as the allow or deny decision. At the desk it steps aside and the terminal prompt appears.
- **MCP server *hamagara*** (stdio, registered with `claude mcp add`). It is also a Claude Code **channel**: in a session started with `core/scripts/claude-hamagara` (`claude --dangerously-load-development-channels server:hamagara`, with `HAMAGARA_CHANNEL=1`), it long-polls Core (`GET /bridge/tasks`) and pushes each phone task into the session as a `notifications/claude/channel` message. While that poll is open, Core knows a terminal is listening in that folder. A task not collected within 30 seconds runs headless instead.
  - *ask_owner*: non-blocking question.
  - *get_answers*: collect answers, optionally waiting for one.
  - *report_progress*: a milestone on the timeline (and a quiet notification when away). Never a call.
  - *notify_done*: explicit completion with a summary.
  - *permission_prompt*: used by headless Claude Code (`--permission-prompt-tool`) for sessions started by phone, where no terminal prompt can appear.
- **CLAUDE.md snippet** (`core/claude-instructions.md`): when to use *ask_owner*, keep working while waiting, never put secrets in a question, end with a plain summary.
- **Tasks by phone:** to the terminal through the channel when a session is listening there. Otherwise `claude -p "<task>" --output-format json` in the project folder, with a new session id, or `--resume <id> --fork-session` to continue a finished session.

### 5.5 Speech

| Need | Engine | Notes |
| --- | --- | --- |
| Speech to text | The phone's own speech recognition | Free, on the phone. English first |
| Text to speech | The phone's own text-to-speech | Free, on the phone |
| Understanding answers | Local matching, then the Claude API | Buttons, numbers and yes/no never need the network |
| PIN | PIN pad on the call screen | Required for high-risk approvals |
| Kinyarwanda, French | Depends on the phone's installed speech languages | To be tested |

The Claude API is the only outside service.

### 5.6 Data model (SQLite)

| Table | Key fields |
| --- | --- |
| **events** | id, type (call, note, reminder, approval, claude_result, system), project, created_at, summary, payload |
| **schedule_items** | id, title, start_at, end_at, importance, recurrence_rule, status |
| **jobs** | id, kind (alarm, reminder, test_call, ask_call, permission_call, done_call), run_at, attempts, max_attempts, state, payload |
| **questions** | id, kind (question, permission), session_id, project, text, options, risk, state, answer, answered_via, detail, delivered_at |
| **sessions** | id, project_path, started_by (phone, desk), status, last_message, last_activity |
| **terminal_tasks** | id, project, session_id, task, state (queued, delivered, moved, expired), created_at, delivered_at |
| **notes** | id, title, body, transcript, project, source |
| **settings** | presence, PIN hash, quiet hours, projects, call timings, languages |

---

## 6. Languages and tools

| Layer | Language / tool | Why |
| --- | --- | --- |
| Core, scheduler, MCP server | **TypeScript on Node.js 24** | Runs TypeScript directly, no build step. Has the MCP SDK and the Claude SDK |
| Web framework | Fastify with @fastify/websocket | Light, with schema validation |
| Database | **SQLite** (better-sqlite3) | One file, no server |
| Brain | Claude API (`claude-opus-5-5`) through the Anthropic TypeScript SDK | Structured answers for option matching and task parsing |
| Mobile app | **Flutter** (Android) | flutter_callkit_incoming for the ringing screen, flutter_foreground_task for the connection, flutter_tts and speech_to_text on the call screen |
| Private network | **Tailscale** | The phone reaches Core from anywhere without opening Core to the internet |

---

## 7. Security

- **Private network only:** Core accepts connections only from this computer, Tailscale addresses, and any extra networks you list. Everything else is refused.
- **API token** on every request: the app, the hooks and the MCP server all send it.
- **PIN for high-risk actions,** typed on the call screen or in the app. Stored as a salted hash. Speech never approves these.
- **Read-back confirmation** before any task starts or any free answer is sent.
- **No secrets spoken aloud:** summaries and questions are scrubbed of keys, tokens and passwords before speaking.
- **Billing safety:** Claude Code tasks started by phone get the environment you started Core with, so a Claude API key set for the Brain never switches Claude Code from your Claude login to API billing.
- **Audit trail:** every approval records how it was answered (voice, button, app) and when.
- **Quiet hours:** no calls at night except alarms and items marked urgent; notifications still arrive.

---

## 8. Build plan

| Phase | Goal | Done when | Status |
| --- | --- | --- | --- |
| **1. Core + scheduler** | SQLite, job runner, REST API, alarm with retries | A wake-up call repeats until answered | Built, tested in the simulator |
| **2. Claude bridge** | Hooks, MCP server, installer, headless tasks, Brain | Claude asks through *ask_owner*, you answer by phone, Claude continues | Built, tested end to end with a simulated phone |
| **3. App** | Ringing screen, call screen with voice and buttons, presence, waiting list, timeline, settings | Hamagara rings the real phone and a call works | Built; first run on a real phone pending |
| **4. Planner + notes** | Evening planning call, block reminders, call-in notes | A full day runs on Hamagara | Planned |
| **5. Hardening** | Start on boot (Core as a Windows service), backups, a week of daily use | No missed calls in a week | Planned |
| **6. Kinyarwanda + French** | Test the phone's speech languages | Usable Kinyarwanda answers | Planned |

---

## 9. Risks and open questions

| Risk | Mitigation |
| --- | --- |
| No mobile data or Wi-Fi on the phone, so it can't ring | Calls retry; everything waits in the app. Plan A (4.3) if this matters |
| Android kills the background connection to save battery | Foreground-service notification, battery optimisation turned off for the app, reconnect with backoff, start on boot |
| The computer sleeps or Core stops, so nothing calls | Keep the computer awake while Claude works; Core reports missed jobs when it comes back |
| Speech recognition mishears | Buttons on every question, read-back before sending, PIN for risky actions |
| A permission is held while you don't answer | Nothing is approved; after 55 minutes it returns to the terminal |
| Claude API unavailable or not signed in | Falls back to local matching (buttons, numbers, yes/no) and plain summaries |
| Notification permission for full-screen calls (Android 14+) | The app asks for it in Settings |

---

## 10. What you need

- Your Android phone with the Hamagara app, mobile data or Wi-Fi, and Tailscale.
- The computer where Claude Code runs, with Node.js 24 and Tailscale.
- Claude API access for the Brain (optional: without it, answers are matched by buttons and simple words).
- No modem, no spare phone, no SIM airtime.
