#!/usr/bin/env node
// Stand-in for `backlog task list --json --watch`. It prints the list in `list.json` of its working
// folder, again after every change, pretty-printed with no newline between objects. A `fail` file
// makes it exit with that text on stderr. `starts` counts the runs, and a `stubborn` file makes it
// ignore SIGTERM. A `once` file makes it exit after it has printed one list.
const fs = require('node:fs')
// `workspace list --json` prints `workspace.json`, and `listed` counts the runs.
if (process.argv.slice(2).join(' ') === 'workspace list --json') {
  fs.appendFileSync('listed', '.')
  process.stdout.write(fs.readFileSync('workspace.json', 'utf8'))
  process.exit(0)
}
// `[--project=<key>] task edit <id> --status=<status> [--force]` changes `list.json`, and adds its arguments to
// `edits`. A `refuse-<id>` file makes it print that text and change nothing.
// An `open-checks-<id>` file makes it refuse without --force.
const edit = process.argv.slice(2)
const force = edit.at(-1) === '--force' && Boolean(edit.pop())
const project = edit[0]?.startsWith('--project=') ? edit.shift().slice('--project='.length) : undefined
if (edit.length === 4 && edit[0] === 'task' && edit[1] === 'edit' && edit[3].startsWith('--status=')) {
  fs.appendFileSync('edits', JSON.stringify(process.argv.slice(2)) + '\n')
  if (fs.existsSync(`refuse-${edit[2]}`)) {
    process.stderr.write(fs.readFileSync(`refuse-${edit[2]}`, 'utf8'))
    process.exit(1)
  }
  if (!force && fs.existsSync(`open-checks-${edit[2]}`)) {
    process.stderr.write('Unchecked acceptance criteria: 1. Check them with --check-ac 1 or use --force to finish anyway.\nNo changes were applied.\n')
    process.exit(1)
  }
  const data = JSON.parse(fs.readFileSync('list.json', 'utf8'))
  data.tasks.find(task => task.id === edit[2] && task.project === project).status = edit[3].slice('--status='.length)
  fs.writeFileSync('list.json', JSON.stringify(data))
  process.exit(0)
}
if (process.argv.slice(2).join(' ') !== 'task list --json --watch') process.exit(9)
fs.writeFileSync('watch.pid', String(process.pid))
fs.appendFileSync('starts', '.')
process.on('SIGTERM', () => {
  if (fs.existsSync('stubborn')) return
  fs.writeFileSync('watch.stopped', 'yes')
  process.exit(0)
})
let last = ''
setInterval(() => {
  if (fs.existsSync('fail')) {
    process.stderr.write(fs.readFileSync('fail', 'utf8'))
    process.exit(1)
  }
  let next
  try { next = JSON.stringify(JSON.parse(fs.readFileSync('list.json', 'utf8')), null, 2) } catch { return }
  if (next === last) return
  process.stdout.write(last = next, () => { if (fs.existsSync('once')) process.exit(1) })
}, 10)
