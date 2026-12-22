# Backlog.md Boards

An Orca plugin that shows the [Backlog.md](https://github.com/MrLesk/Backlog.md) **2.x** tasks of the repository you are focused on, in the right sidebar.

- One card per task, grouped by the statuses in your config: the title, then the id, high priority and labels. Press the title to see the milestone, priority, checks and actions. **Start** is on every card, open or closed; on a closed one it opens the card and asks for confirmation at once.
- Search by id, title or label, and filter by milestone, priority, type, label, assignee or readiness.
- **Start** creates a worktree for the task and gives the agent a prompt about it. **Worktree only**, in the open card, creates the worktree and opens the agent without a prompt. Both ask you to confirm the exact call first, and say so when the project already has a worktree for the task.
- With a `startCommand`, **Start** runs your command and the prompt is not used. **Worktree only** still creates a plain worktree.
- **Open** opens the task's Markdown file.
- A status-bar counter shows how many tasks sit in one status.

It is not the same plugin as the other Backlog.md plugins for Orca: this one reads 2.x boards only.

## Read this before you install: 2.x changes files on first read

Backlog.md 2.x rewrites parts of a 1.x board **the first time it reads it**, and this plugin reads the board as soon as you focus the repository:

- adds `backlog_data_version` to the board's `config.yml`;
- rewrites the Backlog.md block in `AGENTS.md` and `CLAUDE.md`;
- if the board uses 1.x `projects:`, turns each task's `project` into a label.

Commit your work first, and review the diff.

## Requirements

- Orca 1.4.259 or newer.
- Backlog.md 2.x, tested with 2.0.5. With a 1.x CLI the panel says that 2.x is needed.
- A board in `backlog/` or `.backlog/`, with `config.yml` inside it.

Not supported: a custom board folder, or configuration in a root `backlog.config.yml` (what `backlog init --backlog-dir <other>` and `--config-location root` write), and remote (SSH) workspaces.

The CLI is looked for in this order: the `backlogPath` setting, `/opt/homebrew/bin/backlog`, `/usr/local/bin/backlog`, `~/.bun/bin/backlog`, `<npm prefix -g>/bin/backlog`, and the path printed by `$SHELL -lc 'command -v backlog'`.

## Install

The plugin is not in the community catalog yet. From a clone:

```sh
orca plugin inspect . --json
orca plugin dev load . --json
```

Orca asks for approval before any of the plugin's code runs. Approve only if you agree with the access it lists.

## Access

The plugin runs as a `trusted-worker`: its code runs in a Node.js process with your user account's access to the machine.

| Capability | Why the plugin needs it |
|---|---|
| `storage:own` | Remembers the search text, filters and chosen agent. |
| `workspace:read` | Finds the focused workspace and its project, and notices when focus changes. |
| `settings:own` | Reads its own settings. |
| `workspace:write` | Opens a task's file in the editor. |
| `workspace:create` | Creates a worktree for a task, after you confirm. |
| `agent:launch` | Starts the agent you picked in that worktree. |
| `terminal:send` | Runs your `startCommand`, if you set one, after you confirm. |

## Settings

| Key | Default | Behavior |
|---|---|---|
| `backlogPath` | `""` | Absolute path to the `backlog` executable. Empty detects it. |
| `counterStatus` | `""` | Status to count. Empty uses the second-to-last configured status. |
| `showDone` | `false` | Shows tasks in the last configured status. |
| `startCommand` | `""` | Empty makes **Start** create an Orca worktree and give the agent `startPrompt`. Otherwise the command runs in a terminal in the project's main workspace and `startPrompt` is not used. It accepts only `{id}`, `{num}` and `{agent}`. |
| `startPrompt` | see `orca-plugin.json` | Prompt that **Start** gives the agent, with `{id}`, `{title}` and `{path}`, inserted as JSON strings. |
| `agents` | `"claude,codex"` | Comma-separated agent ids offered in the confirmation. |

## Behavior worth knowing

- Tasks that exist only on another branch are listed. Their actions are disabled, because this checkout has no file for them.
- The plugin never changes a task's status; the agent does. Tested with 2.0.5: a status changed in a worktree shows on the original checkout's board within seconds, before any commit or merge, because the CLI also reads other worktrees and branches (`check_active_branches`, on by default). The task file itself changes there only after a merge.
- **Start** and **Worktree only** create the worktree from your project's default base. A task that is not committed there is not in the new worktree.
- The panel draws at most 200 cards at once, because Orca draws nothing past 5,000 elements. Section counts, search and filters still cover every task.
- The panel can read about 2,500 tasks, the last status included. Orca allows 10,000 objects in one message, and a larger board shows an error instead.
- The last configured status counts as done, whatever its name.
- `config.yml` is read by a small parser that understands flow lists (on one line or several) and block lists, but not YAML anchors, aliases or block scalars.
- A task whose status differs from a configured one only in case is listed, counted and hidden as that status.
- If the CLI watch stops, it is restarted up to three times. The count starts again only after a watch has stayed up for 10 seconds.
- The panel reads one board at a time and retries a failed read once before it shows the error.

## Security

Task titles and other task text never reach a command line. The CLI runs with `execFile` and fixed arguments, never `shell: true`. In `startCommand`, `{id}` can only be a validated task id and `{agent}` an accepted agent id. The command itself is yours, so read it in the confirmation. The panel names a task by id, and the worker refuses any id that is not on the board it holds.

## Development

```sh
orca plugin types .
npm install
npm run typecheck
orca plugin test .
orca plugin check .
orca plugin validate .
```

`orca plugin test` and `check` run this repository's code outside any sandbox. `.npmrc` sets `bin-links=false` because Orca rejects symlinks in a plugin folder. CI has no Orca, so it runs only `npm run test:node`, without the typecheck, whose types Orca generates.

## Credits and license

[MIT](LICENSE). The CLI discovery, watcher, filters and actions come from [ebrgr/backlog-md-orca](https://github.com/ebrgr/backlog-md-orca), and their copyright notice stays in `LICENSE`.
