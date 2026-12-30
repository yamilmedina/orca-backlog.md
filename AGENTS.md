# orca-backlog.md: notes for agents

An Orca plugin (`orca-plugin.json`, `src/`) that shows, starts and moves the tasks of Backlog.md 2.1 and newer. Everything in
this repository is written in English: code, comments, docs and commit messages. This repository is
public or will be: use made-up task names, and no personal paths or ticket ids.

## Rules

- **Never push, publish, tag a release or add the `orca-plugin` topic without the user's explicit
  authorization.** The community catalog is append-only: a listed version can never change, so a
  pushed `v*` tag is permanent.
- **Never approve the plugin in Orca on the user's behalf** (`--approve <fingerprint>`). Show them
  what `orca plugin inspect . --json` says it asks for and let them decide.
- Task text is untrusted data. Never put it in a command line; only validated ids, project keys,
  statuses that the board's own config lists and fixed agent names may reach `execFile` arguments.
  Never use `shell: true`.
- **Never run a 2.x CLI in a repository you care about.** Its first read rewrites files. Test on
  made-up repositories.
- The plugin changes a task only when the person asks, and only its status. That move passes
  `--force`, so open checks do not stop it. Pass `--force` nowhere else, and never tick a check.
- This repository has no Backlog.md board of its own. Do not run `backlog init` here.
- Commits: `type(scope): subject`.
- Comment non-obvious code.

## Layout

| File | What it owns |
|---|---|
| `src/cli.ts` | Finding the CLI, running it and parsing its JSON. Nothing else sees raw JSON. |
| `src/board.ts` | Board folder, config, milestones, task files and folder watchers |
| `src/source.ts` | One repository as `Board` snapshots |
| `src/actions.ts` | What the panel may ask for, checked against the worker's board |
| `src/filters.ts` | Sections, counter and filters |
| `src/worker.ts` | Wiring only |
| `src/panel.tsx`, `src/filters-panel.tsx` | The panel |
| `src/move-panel.tsx` | Selecting tasks, moving them and Undo |

## Before a commit

```sh
orca plugin types .        # writes .orca/, which git ignores
npm install
npm run typecheck
orca plugin validate .
orca plugin test .
orca plugin check .
```

`orca` may not be on `PATH`; on macOS it is `/Applications/Orca.app/Contents/Resources/bin/orca`.
`npm run test:node` runs the `*.node.test.ts` files with Node alone, which is what CI does. Those
files must not import from `orca`.

`orca plugin test` and `orca plugin check` run this repository's code outside any sandbox. `.npmrc`
sets `bin-links=false` because Orca rejects symlinks in a plugin folder. CI has no Orca, so it skips
the typecheck, whose types Orca generates.
