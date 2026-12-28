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
