# Backlog.md Boards reference

Settings, access, and limits of the plugin. To install it and start a task, see the [README](../README.md).

## Settings

| Key | Default | Behavior |
|---|---|---|
| `backlogPath` | `""` | Absolute path to the `backlog` executable. Empty detects it. |
| `counterStatus` | `""` | Status to count in the status bar. Empty uses the second-to-last configured status. |
| `showDone` | `false` | Shows tasks in the last configured status. |
| `startCommand` | `""` | Empty makes **Start** create a worktree and give the agent `startPrompt`. A command replaces both. |
| `startPrompt` | See [`orca-plugin.json`](../orca-plugin.json) | Prompt that **Start** gives the agent. |
| `agents` | `"claude,codex"` | Comma-separated agent ids offered in the confirmation. |
| `workspacePath` | `""` | Workspace folder, absolute or starting with `~/`. Empty is off. |

### `startPrompt` placeholders

`{id}`, `{title}`, and `{path}`. The plugin inserts each value as a JSON string.

### `startCommand` placeholders

`{id}`, `{num}`, `{agent}`, and `{project}`. `{num}` is the id without its prefix. `{project}` is the `--project` key of the task's project in a workspace, and empty in a single repository. The plugin refuses any other placeholder in braces.

The command runs in a terminal in the project's main workspace. In a workspace, that is the Orca repository of the task's project. **Worktree only** ignores `startCommand` and creates a plain worktree.

### How the plugin finds `backlog`

The plugin uses the first executable it finds, in this order:

1. The `backlogPath` setting
2. `/opt/homebrew/bin/backlog`
3. `/usr/local/bin/backlog`
4. `~/.bun/bin/backlog`
5. `<npm prefix -g>/bin/backlog`
6. The path printed by `$SHELL -lc 'command -v backlog'`

## Access

The plugin is a `trusted-worker`. Its code runs in a Node.js process with your user account's access to the machine.

| Capability | Why the plugin needs it |
|---|---|
| `storage:own` | Remembers the search text, filters, and chosen agent. |
| `workspace:read` | Finds the focused workspace and its project, and notices when focus changes. |
| `settings:own` | Reads its own settings. |
| `workspace:write` | Opens a task's file in the editor, and switches to the workspace that holds it. Switches to an agent or a worktree when you press **Go to agent** or **Go to worktree**. |
| `workspace:create` | Creates a worktree for a task, after you confirm. |
| `agent:launch` | Starts the agent you chose in that worktree. |
| `terminal:send` | Runs your `startCommand`, if you set one, after you confirm. |

### Task text and commands

- Task titles and other task text never reach a command line.
- The plugin runs the CLI with `execFile`, never with `shell: true`. The arguments are fixed, except when you move a task: then they also hold its validated id, its project's key, and a status that the project's `config.yml` lists.
- In `startCommand`, `{id}` is always a validated task id and `{agent}` is always an accepted agent id. The rest of the command is yours, so read it in the confirmation.
- The panel names a task by project and id. The worker refuses one that is not on the board it holds.
- In a workspace, `{project}` is always a slug: letters, digits, `.`, `_` and `-`, or `.` for the workspace root. The plugin refuses to start a task of a project with another key.

## Tasks and statuses

- The panel reads one board at a time: a repository's, or a workspace's.
- The last configured status counts as done, whatever its name.
- If a task's status differs from a configured status only in case, the plugin treats them as the same status.
- Tasks that exist only on another branch are listed with their actions disabled.
- The plugin changes a task's status only when you [move it](#moving-tasks). **Start** does not: the agent does.
- A status changed in a worktree shows on the original checkout's board within seconds, before any commit or merge. The CLI reads other worktrees and branches when `check_active_branches` is on, which is the default. This was tested with 2.1.1. The task file in the original checkout changes only after a merge.
- **Start** and **Worktree only** create the worktree from your project's default base. A task that is not committed there is not in the new worktree.

## Moving tasks

- Each task is one `backlog task edit <id> --status=<status> --force`, one after another. Backlog.md normally refuses to finish a task with open checks. `--force` lets your choice through, and leaves the checks unticked.
- The change is made in the task's file in this checkout. The plugin commits nothing. If the board's `config.yml` has `auto_commit: true`, Backlog.md does.
- If an agent has the same task in its own worktree, the board shows the newest of the two statuses. The two files stay different until you merge, and Git may then report a conflict. This was tested with 2.1.1.
- With tasks of several projects, the list offers only the statuses that all of those projects have.
- Ticked tasks stay ticked when you search or filter. The count says how many are not shown, and they move too. Another project or another focus clears the ticks.
- What a move did, and its **Undo**, show only on the board and project where you made it. Go back there to see them.
- **Undo** covers the last move. It leaves a task alone if its status has changed again since, and can be pressed again for a task that could not be moved back. Backlog.md accepts only configured statuses, so a task cannot go back to one that `config.yml` does not list. The task's file keeps both moves in its history.
- If you focus another repository while tasks are moving, the rest are not moved. In a workspace, choosing another project does the same.

## Workspaces

### Which board

A focused folder whose own `config.yml` has a non-empty `projects` list shows that workspace. Without `backlog_data_version`, one of the listed folders must also have a board, because a 1.x board may have a `projects` list of names. Any other folder with its own board shows that board. A folder without one shows `workspacePath`, if set.

### Which project is chosen

On every focus change the panel chooses the first of these, else **All projects**:

1. The project whose folder holds the focused folder. The deepest wins.
2. The project whose folder holds the focused workspace's Orca repository.
3. The project whose key, or else whose `project_name`, is the Orca repository's name, ignoring case.

The workspace root, `.`, is listed only when it has tasks, and is never chosen this way. Focusing the workspace folder shows **All projects**, except when **Open** takes you there: the panel then stays as it is. Your own choice holds until the focus changes, and is not stored.

### The Orca repository of a project

The first of these, ignoring case, on this computer only:

1. The repository in the project's folder.
2. The one named like the project's key.
3. The one named like its `project_name`.

A match by name never takes the workspace folder's own repository, or one inside another project's folder. If your code is there, the card says **not in Orca**: move the code, or keep the board in the code's repository. If two projects would take the same repository by name, the one whose key matches gets it. Otherwise neither does. The worker looks again when you prepare and when you confirm. The list on screen is read again on every focus change.

### Keys and folders

- A project's key is its folder name. When two folders have the same one, the panel shows one entry that cannot be read, and leaves out the tasks of both.
- A project may be outside the workspace folder, or a link to a folder elsewhere. **Open** uses the closest Orca workspace that holds the task's file, and switches to it.

### The Start prompt

The agent works in the code repository, where the board is not. Before your `startPrompt`, the plugin says so and gives the command that reads the task, for example:

```sh
cd '/path/to/workspace' && backlog --project flower-shop task view TASK-1 --plain
```

It also says that every `backlog` command must run there with `--project`, including commands that `startPrompt` names. `{path}` and the path in the task metadata are relative to the workspace folder.

### Limits

- The plugin reads the workspace only if the root `config.yml` has `backlog_data_version`, and checks it again before **Start** and **Worktree only**. A project without the key shows as **needs an upgrade** and its tasks are left out: `backlog --project <key>` would convert it.
- A project folder that appears after being missing, and a board that appears in a focused repository that had none, show after the next focus change.
- A project folder renamed or removed while the panel is open shows as missing only after the next focus change.
- The project list is read again when the root `config.yml` changes.
- The agent must find `backlog` on its own `PATH`.

## Go to agent and Go to worktree

- After a worktree is created, the card offers **Go to agent**. It offers **Go to worktree** instead when Orca returns no terminal.
- If Orca cannot focus the agent's terminal, **Go to agent** opens its worktree.
- When the project already has a worktree for the task, the confirmation offers **Go to worktree**. With several matching worktrees, it names and opens the one used most recently. If Orca reports no activity for them, it takes the one with the highest number.
- That button is left out when you are already in that worktree.
- A custom `startCommand` gets no such button.
- With Orca 1.4.319, an agent that this plugin starts opens in a terminal, even if your setting for that agent is Chat. This was confirmed in the app.

## Board configuration

- The plugin starts `backlog` only if `config.yml` has a top-level `backlog_data_version` key, because any 2.x CLI converts a board without it on its first read. It checks before every start. If the key goes away, for example after `git switch`, it stops reading the board. A switch to a 1.x branch within a few hundredths of a second after the CLI starts can still convert that board. If it cannot read `config.yml`, it starts nothing.
- The plugin reads `schemaVersion` 3, which Backlog.md 2.1 writes. It reports an older CLI for 1 and 2, and refuses any other version.
- The board folder must be `backlog/` or `.backlog/`, with `config.yml` inside it. The plugin does not read the layouts that `backlog init --backlog-dir <other>` and `backlog init --config-location root` create.
- The parser for `config.yml` reads flow lists, on one line or several, and block lists. It does not read YAML anchors, aliases, or block scalars.

## Limits

| Limit | Value | What happens past it |
|---|---|---|
| Cards drawn at once | 200 | The other cards are not drawn. Section counts, search, and filters still cover every task. Orca draws nothing past 5,000 elements. |
| Tasks on a board | About 2,500, finished tasks included | The panel shows an error. Orca allows 10,000 objects in one message. |
| Restarts of a stopped CLI watch | 3 | The plugin stops restarting it. The count resets after a watch stays up for 10 seconds. |
| Retries of a failed board read | 1 | The panel shows the error. |
