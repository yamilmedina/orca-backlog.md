// Renders for `orca plugin check` and `orca plugin shot`, with made-up tasks only. State that a
// person reaches by pressing is set directly, because a scenario cannot press.
import { defineCheck } from 'orca/testing'
import { set } from 'orca'
import { feedback, opened, type Feedback } from './panel.tsx'
import { board, preview, problems, ready, task } from './panel-data.ts'
import type { Snapshot } from './protocol.ts'

// A long title, high priority, labels and a task from another branch, at the top of the list.
const mixed = ready({ tasks: [
  task('TASK-31', 'Show a warning before an import replaces every saved filter and report layout', { priority: 'high', labels: ['usability', 'reports'] }),
  task('TASK-32', 'Sync favourite cities', { labels: ['sync'], onOtherBranch: true }),
  ...board.tasks
] })
const snapshot = (value: Snapshot = ready()) => ({ requests: { 'tasks.get': value } })
const showing = (id: string, state: Feedback | null = null) => ({
  requests: { 'tasks.get': () => {
    set(opened, `/${id}`)
    set(feedback, state)
    return ready()
  } }
})
const confirming = (action: 'start' | 'dispatch') =>
  showing('TASK-12', { key: '/TASK-12', kind: 'confirm', input: { project: null, id: 'TASK-12', agent: 'claude', action }, preview: preview(action === 'dispatch') })

export default defineCheck({
  mixedList: snapshot(mixed),
  showDone: snapshot(ready({}, { showDone: true })),
  openTask: showing('TASK-12'),
  otherBranch: showing('TASK-21'),
  confirmStart: confirming('start'),
  confirmDispatch: confirming('dispatch'),
  created: showing('TASK-12', { key: '/TASK-12', kind: 'done', title: 'Worktree created' }),
  failed: showing('TASK-12', { key: '/TASK-12', kind: 'error', title: 'Could not create the worktree', message: 'A worktree named task-12 already exists.' }),
  dispatchBlocked: { requests: { 'tasks.get': () => { set(opened, '/TASK-12'); return ready({}, { dispatchBlocked: true }) } } },
  filtersActive: { ...snapshot(), persisted: { plugin: { filters: [{ root: '/demo/web-app', filters: { milestone: 'v:m-0' } }] } } },
  noMatches: { ...snapshot(), persisted: { plugin: { search: 'absent' } } },
  empty: snapshot(ready({ tasks: [] })),
  ...Object.fromEntries(Object.entries(problems).map(([name, value]) => [name, snapshot(value)]))
})
