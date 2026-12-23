---
name: taskherd
description: Run several coding tasks as separate AI CLI sessions that the user can watch in taskherd. Use BEFORE starting two or more sub-agents that will change code, or before calling another AI CLI (claude, grok) from a shell, and whenever the user asks to split work into parallel tasks, user stories or an epic, asks how those tasks are going, or sends review comments or bugs for one of them. Not for one small change, or for sub-agents that only search, read or review.
---

# taskherd

taskherd starts one AI CLI session per task, each in its own git worktree and branch. The user sees only what goes through it: sub-agents you start yourself, or a `claude -p` you run in a shell, never appear there. So for work like this, let taskherd start the sessions instead.

## Use it or not

- **Use it** for two or more pieces of work that change code and can each be described on their own.
- **Do not use it** for one small change, for searching or reviewing, or when you need the answer within this turn. Work normally.
- If the taskherd tools are missing, or the folder is not a git repository with a commit, say so and work normally. Do not call other AI CLIs yourself as a substitute.
- If you were started by taskherd, just do your task. It refuses nested use.

## Start

1. **Split.** Tasks that run together should touch different files. If one needs another's result, or both must edit the same file, use `dependsOn`.
2. **`create_epic`** with the absolute path of the repository. One epic per goal: add no unrelated work to it, and do not register the same work twice (check `status` first if you may have done so).
   - `title`: a few words. The user reads it in a small window.
   - `prompt`: everything the agent needs. It cannot see this conversation. Name the files, the expected behaviour, how to test it, and what not to touch.
   - `cli`: `claude` unless the user asks for Grok.
   - `allow`: only the commands the tasks need, such as `Bash(npm test)`. Without it, agents can only edit files. Leave out git commands: taskherd commits for them.
   - Tasks start from the last commit. Tell the user if there are uncommitted changes the tasks would need.
3. **`start`**. It returns at once. Tell the user what you started and the epic id, then stop: the runs go on without you. Do not poll in a loop, and do not do the same work yourself meanwhile.

## Follow up

- **Progress**: call `status` when asked. Report what is stuck first, with its question.
- **Stuck on a decision**: pass the question to the user, then send their answer with `resume_task`. Answer it yourself only if the user already told you.
- **Review comments or bugs**: `resume_task` on the task that made the code, so the same session continues. Do not create a new task for it.
- **Done** is the agent's own claim. Before you call the work finished, look at the branch and run its tests.
- taskherd never merges or pushes. Give the user the branch names, and merge only when asked.
