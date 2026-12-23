# taskflock

Give each task its own AI coding session, run them in parallel or in order, and come back to any of them later.

taskflock is an [MCP](https://modelcontextprotocol.io) server and a command line tool. It drives **Claude Code** and **Grok Build** (`grok`) on your machine, and an AI assistant can use it as easily as you can.

[中文说明](#中文说明)

![Five tasks run, the client disconnects and reconnects, and one session is resumed for a review comment](docs/demo/demo.svg)

*A replay of a real run with Claude Code, with waiting time shortened. [How it was made](docs/demo).*

## What it does

- **One session per task.** Each task gets its own CLI session, git worktree and branch, so parallel agents never edit the same files on disk.
- **Order where it matters.** A task with `dependsOn` starts when those tasks are done, with their branches merged in.
- **Resumable.** taskflock remembers each task's session id, branch and latest commit. Send a review comment or bug report, and the *same* session continues on the same branch.
- **One overview.** See what is waiting, running, done or stuck, and why it is stuck.
- **Runs outlive the client.** Close the terminal or the MCP client and the agents keep working.

taskflock never pushes, and never touches your own checkout. You review and merge the branches.

## Desktop app

<img src="docs/app.png" width="750" alt="A small floating list of tasks with a progress ring, the same list in use with a question and reply box, and the list folded into just the ring.">

On Windows, `taskflock app` puts a small floating list on your desktop. It has no background of its own: at rest you see only the progress ring, the tasks and their state. Point at it for the menu and a soft backing, click a task to read its question and reply, or click the ring to fold it away. With more than one group, the others are listed below with their progress: click one to switch. Drag it anywhere. Closing it does not stop the tasks. The interface is in English and Chinese.

The text turns dark or light to suit what is behind it. For that, the app reads the brightness of a thin strip of screen beside itself once a second, and keeps nothing.

It is compiled on first use with the C# compiler that is part of Windows, so there is nothing else to install. *The picture shows sample data.*

## Supported CLIs

| CLI | Status |
|---|---|
| Claude Code (`claude`) | Tested with version 2.1.355 on Windows |
| Grok Build (`grok`) | **Written from the public docs and tested against a fake CLI. Not yet verified with the real one** |

Check your own setup with `taskflock doctor claude` or `taskflock doctor grok`. It creates a session in an empty temporary repository, resumes it, and prints only pass or fail. It uses a little of your quota.

## Quick start

You need Node.js 24 or later, git, and a CLI that is installed and signed in.

```sh
git clone https://github.com/yongsoonhong/taskflock.git
cd taskflock
npm install        # also builds
npm link           # makes the taskflock command available
```

Try the example, a small todo app with five tasks (this uses your Claude quota):

```sh
node examples/setup.mjs ../taskflock-demo
taskflock create ../taskflock-demo/todo-tasks.json --start
taskflock status --watch
```

Then continue one of the sessions, using the group id that `create` printed:

```sh
taskflock resume <group> T1 "PR review: reject text longer than 100 characters."
```

### As an MCP server

```sh
claude mcp add taskflock -- node /path/to/taskflock/dist/cli/main.js mcp
```

Then ask, for example: *"Split this feature into tasks, run them with taskflock, and tell me what gets stuck."*

| Tool | Purpose |
|---|---|
| `create_group` | Register a group and its tasks |
| `start` | Start all or some tasks in the background |
| `status` | State, reason, session id, branch and commit of every task |
| `resume_task` | Send a follow-up to a task's session |
| `get_result` | One task's summary, worktree and run history |
| `hide_group` | Take a group off the overview, or put it back |
| `cancel` | Stop running tasks and unqueue waiting ones |

### Teach your AI when to use it

An assistant that calls another AI, or itself, through a CLI bypasses taskflock, and you will not see that work here. The included [skill](skills/taskflock/SKILL.md) gives it one rule: create a task group in taskflock first, even for a single call. The same goes for parallel sub-agents that change code. Its built-in sub-agents that only research are left alone. To install it for all your Claude Code projects, copy the folder:

```sh
cp -r skills/taskflock ~/.claude/skills/
```

### Tidy up

`taskflock hide <group>` takes a group off the overview and `hide --done` does so for all finished ones; `unhide` brings one back, and so does resuming one of its tasks. `taskflock remove <group>` deletes its record, logs and worktrees. Branches always stay, and it refuses if a worktree has uncommitted work. The desktop app has the same in its menu.

### Group file

```json
{
  "name": "Todo CLI",
  "repo": "./todo-app",
  "maxParallel": 3,
  "allow": ["Bash(npm test)"],
  "tasks": [
    { "key": "T1", "title": "Add an item", "prompt": "Create ..." },
    { "key": "T2", "title": "Remove an item", "prompt": "Create ...", "cli": "grok", "dependsOn": ["T1"] }
  ]
}
```

Optional fields: `base`, `timeoutMinutes` (60) and `stallMinutes` (10) on the group; `cli` (`claude`), `model` and `dependsOn` on a task.

## How it works

```mermaid
flowchart LR
  AI[AI assistant] -->|MCP| Core
  You -->|command line| Core
  You --> App[Desktop app] --> Core
  Core[Core: plan, schedule, status] <--> DB[(SQLite)]
  Core -->|spawns, detached| R1[Runner T1] & R2[Runner T2]
  R1 --> C[claude] --> W1[worktree + branch T1]
  R2 --> G[grok] --> W2[worktree + branch T2]
  R1 & R2 -->|heartbeat, state| DB
```

```mermaid
stateDiagram-v2
  [*] --> pending
  pending --> queued: start
  queued --> running: dependencies done, slot free
  running --> done
  running --> blocked: needs a decision
  running --> failed: error, timeout, crash
  running --> cancelled: cancel
  done --> queued: resume
  blocked --> queued: resume
  failed --> queued: resume
  cancelled --> queued: resume
```

### Design decisions

- **No daemon.** Each run is a detached process that claims its task in a SQLite transaction and starts the next ready tasks when it ends. There is no service to install or restart.
- **Crashes are visible.** Runners write a heartbeat. If one dies, the next status check marks its task failed, and the session can be resumed.
- **"Done" must be said.** Agents end with a structured report. Stopping without one counts as stuck, not done.
- **taskflock commits, not the agent.** Every run that ends as done or blocked is committed the same way for every CLI, so the recorded commit is always the real branch head.
- **Fewest permissions.** Agents may edit files in their worktree, and run only the commands you list in `allow`. The CLIs' "skip all permissions" flags are never used.
- **No runaway nesting.** Agents started by taskflock cannot start more.
- **Adding a CLI takes one file.** Implement [`Adapter`](src/adapters/types.ts): how to build the command, and how to read its output.

### Limits

- A worktree is not a security sandbox. Commands you allow run with your user's rights, so use taskflock with repositories and prompts you trust.
- "Done" is the agent's own claim. Review the branch, or run your tests on it.
- If you resume a task that others were built on, they do not pick up the change until you resume them too.
- Claude sessions start without your configured MCP servers.
- Prompts and agent output are stored unencrypted in `~/.taskflock`. Worktrees there are kept until you `taskflock remove` the group.
- Only local sessions are managed, not cloud agents.
- It uses Node's built-in SQLite, which Node still marks as experimental.

## Tests

```sh
npm test
```

The tests use real git repositories, real background processes and a real MCP client, but fake CLIs, so they need no account and cost nothing. The fakes reject any flag that is not in the documented set, and cover blocked, crashed, hung and garbled runs. CI runs on Windows and Linux. The desktop window itself has no automated tests; its backend does.

## Related projects

Others work on the same problem, for example [Bernstein](https://mcpservers.org/servers/chernistry/bernstein) and [AIWander/manager](https://github.com/AIWander/manager). taskflock stays small and concentrates on resuming sessions, surviving crashes and working well on Windows.

## 中文说明

taskflock 为一个任务组里的每个任务开一个独立的 AI CLI 会话（Claude Code 或 Grok Build），可以并行，也可以按依赖顺序执行。

- 每个任务有自己的会话、git worktree 和分支，互不影响。
- 记住会话 ID、分支和最新 commit，收到 PR review 或 QA 反馈后，能回到**同一个会话**继续改。
- 在一个地方看到所有任务：等待、在跑、做完、卡住，以及卡住的原因。
- Windows 上运行 `taskflock app`，会出现一个没有背景的悬浮小窗：看状态、回答问题、发修改意见，点圆环可以收起，中英文可切换。有多个任务组时，下面会列出其他任务组和进度，点一下就切换。
- 同时是 MCP server 和命令行工具，AI 和人都能用；关掉客户端，任务也会继续跑。
- 附带一个 [skill](skills/taskflock/SKILL.md)：只要 AI 用 CLI 调用别的 AI 或它自己，哪怕只调一个，也会先在 taskflock 建一组任务再跑，你就能看到进度。
- 不想再看到的任务组可以隐藏或删除，代码分支始终保留。
- 不会 push，也不会动你自己的工作目录，由你来审查和合并。

Grok 适配器按公开文档编写，只用假 CLI 测试过，尚未经真机验证。可以用 `taskflock doctor grok` 检查。

## License

[MIT](LICENSE)
