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

### `startPrompt` placeholders

`{id}`, `{title}`, and `{path}`. The plugin inserts each value as a JSON string.

### `startCommand` placeholders

`{id}`, `{num}`, and `{agent}`. `{num}` is the id without its prefix. The plugin refuses any other placeholder in braces.

The command runs in a terminal in the project's main workspace. **Worktree only** ignores `startCommand` and creates a plain worktree.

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
| `workspace:write` | Opens a task's file in the editor. Switches to an agent or a worktree when you press **Go to agent** or **Go to worktree**. |
| `workspace:create` | Creates a worktree for a task, after you confirm. |
| `agent:launch` | Starts the agent you chose in that worktree. |
| `terminal:send` | Runs your `startCommand`, if you set one, after you confirm. |

### Task text and commands

- Task titles and other task text never reach a command line.
- The plugin runs the CLI with `execFile` and fixed arguments, never with `shell: true`.
- In `startCommand`, `{id}` is always a validated task id and `{agent}` is always an accepted agent id. The rest of the command is yours, so read it in the confirmation.
- The panel names a task by id. The worker refuses an id that is not on the board it holds.

## Tasks and statuses

- The panel reads one board at a time.
- The last configured status counts as done, whatever its name.
- If a task's status differs from a configured status only in case, the plugin treats them as the same status.
- Tasks that exist only on another branch are listed with their actions disabled.
- The plugin never changes a task's status. The agent does.
- A status changed in a worktree shows on the original checkout's board within seconds, before any commit or merge. The CLI reads other worktrees and branches when `check_active_branches` is on, which is the default. This was tested with 2.1.1. The task file in the original checkout changes only after a merge.
- **Start** and **Worktree only** create the worktree from your project's default base. A task that is not committed there is not in the new worktree.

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
