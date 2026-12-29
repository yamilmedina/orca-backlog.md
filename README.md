<p align="center">
  <img src="assets/icon.png" width="96" height="96" alt="">
</p>

<h1 align="center">Backlog.md Boards</h1>

<p align="center">
  See your <a href="https://github.com/MrLesk/Backlog.md">Backlog.md</a> tasks in Orca's sidebar, and start an agent on one in its own worktree.
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/start-a-task-dark.png">
  <img src="assets/start-a-task-light.png" alt="The panel in three steps: a list of task cards with Start buttons, a confirmation that names the project, worktree and agent, and a message that says the worktree was created and the agent was given the task.">
</picture>

## What you can do

- **Start a task.** Orca creates a worktree, opens the agent you chose, and gives it the task.
- **Set up a worktree yourself.** **Worktree only** opens the agent without a prompt, so you write the first message.
- **Find a task.** Search by id, title, or label. Filter by milestone, priority, type, label, assignee, or readiness.
- **Move several tasks at once.** Tick the tasks and choose a status. **Undo** puts them back.
- **Read the full task.** **Open** shows the task's Markdown file in Orca's editor.
- **Follow the work.** When an agent changes a status in its worktree, your main board shows the change before any commit or merge.
- **Keep count.** The status bar shows how many tasks have one status. You choose the status.

Each repository shows its own board. The panel switches when you focus another repository. Repositories without a board of their own can show a shared [workspace](#workspaces).

## Workspaces

A Backlog.md workspace keeps the tasks of several projects in one folder, apart from the code. The panel shows them together.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/workspaces-dark.png">
  <img src="assets/workspaces-light.png" alt="Three views of a workspace: all projects, with the project name on each card; only the flower-shop project; and the confirmation that starts a flower-shop task in the flower-shop repository.">
</picture>

Set **Workspace folder** (`workspacePath`) to that folder, as an absolute path or one that starts with `~/`. Then:

- A repository without its own board shows the workspace. So does the workspace folder itself. A repository with its own board shows that board, as before.
- A list above **Search** offers **All projects** and each project, with its number of open tasks. With **All projects**, each card starts with the project name.
- When you focus another workspace in Orca, the panel chooses the project that matches it: the folder you are in, else its Orca repository's folder, else its Orca repository's name. The status bar counts that project.
- **Start** and **Worktree only** create the worktree in the Orca repository of the task's project, whatever you have focused. The agent is told where the workspace is.
- **Open** needs an Orca workspace that holds the task's file: the project's folder, or a folder above it. Orca switches to that workspace, and the panel keeps the project it shows. If the file is in a repository with its own board, the panel shows that board.

A project may live outside the workspace folder, or be a link to a folder elsewhere. Each project folder needs its own name, because Backlog.md uses it as the project's key.

A project finds its Orca repository by its folder. If your code is elsewhere, give the Orca repository the same name as the project's folder or its `project_name`. Case does not matter. Without that repository, the card says **not in Orca**.

## Before you install

This is not the same plugin as the other Backlog.md plugins for Orca. This one needs Backlog.md 2.1 or newer.

You need:

- Orca 1.4.259 or newer.
- Backlog.md 2.1 or newer. The plugin is tested with 2.1.1.
- A local repository with its board in `backlog/` or `.backlog/`, and `config.yml` inside that folder, or a local [workspace](#workspaces).

Remote (SSH) workspaces, custom board folders, and a root `backlog.config.yml` are not supported.

### If your board comes from Backlog.md 1.x

The plugin does not convert boards. For a 1.x board it runs nothing and shows what to run. A board that only Backlog.md 2.0.0 has used gets the same message.

1. Commit your work.
2. In the repository, run `backlog task list --plain` with Backlog.md 2.1 or newer.
3. Review the diff.
4. Commit the changes. Until you do, new worktrees still have the old board.

The board then opens by itself. If it does not, the command printed what to fix first. Expect these changes in the diff:

- `config.yml` has a new `backlog_data_version`.
- The Backlog.md block in `AGENTS.md` and `CLAUDE.md` is rewritten.
- If the board used 1.x `projects:`, each task's `project` is now a label.

## Install

The plugin is not in Orca's community catalog yet. Load it from a clone:

1. Clone the repository.

	```sh
	git clone https://github.com/yamilmedina/orca-backlog.md.git
	cd orca-backlog.md
	```

2. Review the access that the plugin asks for.

	```sh
	orca plugin inspect . --json
	```

3. Load the plugin.

	```sh
	orca plugin dev load . --json
	```

4. When Orca asks for approval, approve the plugin only if you agree with the access it lists. None of its code runs before that.

The plugin runs with your user account's access to the machine. See [why it needs each capability](docs/reference.md#access).

## Start your first task

1. Focus a repository that has an upgraded Backlog.md board.
2. Open **Backlog.md** in the right sidebar.
3. Press **Start** on a task. The card opens and shows the project, the worktree name, and the agent.
4. Choose an agent.
5. Press **Create worktree**.

The card says **Worktree created**, and the agent starts in the background. The default prompt tells the agent to move the task to your board's in-progress status. **Start** itself changes no status.

Press **Go to agent** in that message to switch to the new agent. Nothing switches by itself, so you stay on the board until you press it.

If the project already has a worktree for the task, the confirmation tells you before you create another one. Press **Go to worktree** there to open it instead. That creates nothing.

## Move tasks to another status

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/move-tasks-dark.png">
  <img src="assets/move-tasks-light.png" alt="Moving tasks in three steps: task cards with tick boxes, two ticked tasks with the Move to list above them, and a message that says two tasks moved to In Progress, with an Undo button.">
</picture>

1. Tick the tasks. They can be in different statuses.
2. Choose a status in **Move to…**, above the list. The tasks move at once.

Press **Undo** in the message to put every task back where it was. If a task cannot move, the others still do. That one stays ticked, with the reason.

You can finish a task that still has open checks. The checks stay as they are.

The plugin changes the task files in the checkout you have focused, or in your workspace. It does not commit them. See [how moving works](docs/reference.md#moving-tasks).

## Change the settings

You can change these settings of the plugin in Orca:

| To do this | Set |
|---|---|
| Offer other agents | `agents`, for example `claude,codex,gemini` |
| Change what **Start** tells the agent | `startPrompt` |
| Run your own command when you press **Start** | `startCommand` |
| Count a different status in the status bar | `counterStatus` |
| Show finished tasks | `showDone` |
| Use a specific Backlog.md executable | `backlogPath` |
| Show a workspace | `workspacePath` |

The [reference](docs/reference.md) lists the defaults, the placeholders, and the limits.

## If something looks wrong

| You see | Cause |
|---|---|
| **Backlog CLI not found** | Backlog.md is not installed, or it is in a folder that the plugin does not search. Set `backlogPath` to the executable. |
| **Backlog.md 2.1 or newer is needed** | The plugin found an older `backlog`. Update it, or set `backlogPath` to a newer one. After an update, focus another repository and come back. |
| **This board needs an upgrade** | The board is still in the 1.x format. See [If your board comes from Backlog.md 1.x](#if-your-board-comes-from-backlogmd-1x). |
| **Start** is disabled on one task | The task exists only on another branch, so this checkout has no file for it. |
| **Workspace folder not usable** | `workspacePath` is not an absolute or `~/` path, is not there, or is not a workspace. The message says which. |
| **Could not read** a project | Its folder or board is missing, or the board is in the 1.x format. Upgrade it as above, in that project's folder. The other projects still show. |
| **not in Orca** on a card | No Orca repository has the project's folder or name. Add it to Orca, then focus another repository. |
| **More than one Orca repository is named** | Two repositories match the project's name. Rename one. |
| **Two projects match the Orca repository** | Two projects have that name, and neither is alone in having it as its folder name. Rename the repository to match one project's folder. |
| **Two projects use this key** | Two project folders have the same name. Rename one. |
| **folder to Orca to open its tasks** | No Orca workspace holds the task's file. Add the project's folder, or a folder above it. |
| **This workspace needs an upgrade** | The workspace folder is in the 1.x format. Upgrade it as above, in the workspace folder. |
| A task is missing in the new worktree | The task is not committed on your project's default base branch. |

## Develop

[AGENTS.md](AGENTS.md) describes the source layout and the checks to run before a commit.

## Credits

[ebrgr/backlog-md-orca](https://github.com/ebrgr/backlog-md-orca) inspired this plugin. The CLI discovery, watcher, filters, and actions started from its code. Its copyright notice stays in [LICENSE](LICENSE).

This project uses the [MIT license](LICENSE).
