---
name: taskflock
description: Register work in taskflock before an AI CLI runs it, so the user can watch it. Use BEFORE calling any AI through a CLI (claude -p, grok, codex and so on), whichever AI you are, also when you call yourself, also for a single call, and also for research or review. Use it too before starting two or more sub-agents that will change code, and when the user asks to run tasks in parallel, asks how those tasks are going, or sends review comments or bugs for one of them. Not for built-in sub-agents that only search, read or review, or for a small change you make yourself.
---

# taskflock

taskflock runs a group of tasks, each in its own AI CLI session with its own git worktree and branch. The user watches them in one place, but sees only what goes through taskflock.

**The rule: whenever an AI uses a CLI to call another AI, or itself, it first creates a task group in taskflock, and lets taskflock run it.** It does not matter which AI calls which. One call is a group with one task.

## When

| You are about to | Do this |
|---|---|
| Call an AI through a CLI, even once, even only to research or review | taskflock |
| Start two or more built-in sub-agents that change code | taskflock |
| Start built-in sub-agents that only search, read or review | Work normally |
| Make a small change yourself | Work normally |

- **If you were started by taskflock**, do your task yourself and call no other AI. taskflock refuses nested use.
- **If taskflock cannot run it**, say why: its tools are missing, the folder is not a git repository with a commit, or the CLI is not `claude` or `grok`. Then ask before calling the CLI directly, because the user will not see that run. If they already asked for that CLI by name, just tell them.

## Start

1. **Split.** Tasks that run together should touch different files. If one needs another's result, or both must edit the same file, use `dependsOn`.
2. **`create_group`** with the absolute path of the repository. One group per goal: add no unrelated work to it, and do not register the same work twice (check `status` first if you may have done so).
   - `name` and `title`: a few words. The user reads them in a small window.
   - `prompt`: everything the agent needs. It cannot see this conversation. Name the files, the expected behaviour, how to test it, and what not to touch. For research or review, say that it must change no files and must put its answer in the summary.
   - `cli`: `claude` unless the user asks for Grok.
   - `allow`: only the commands the tasks need, such as `Bash(npm test)`. Without it, agents can only edit files. Leave out git commands: taskflock commits for them.
   - Tasks start from the last commit. Tell the user if there are uncommitted changes the tasks would need.
3. **`start`**. It returns at once, and the runs go on without you. Tell the user what you started and the group id, and do not do the same work yourself meanwhile.
   - Normally, stop there.
   - If you need the answer to go on, check `status` about every 30 seconds, then read it with `get_result`.

## Follow up

- **Progress**: call `status` when asked. Report what is stuck first, with its question.
- **Stuck on a decision**: pass the question to the user, then send their answer with `resume_task`. Answer it yourself only if the user already told you.
- **Review comments or bugs**: `resume_task` on the task that made the code, so the same session continues. Do not create a new task for it.
- **Done** is the agent's own claim. Before you call the work finished, look at the branch and run its tests.
- taskflock never merges or pushes. Give the user the branch names, and merge only when asked.
