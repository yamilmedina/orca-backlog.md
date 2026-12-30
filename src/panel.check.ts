// Renders for `orca plugin check` and `orca plugin shot`, with made-up tasks only. State that a
// person reaches by pressing is set directly, because a scenario cannot press.
import { defineCheck } from 'orca/testing'
import { set } from 'orca'
import { placeOf, progress, result, selected } from './move-panel.tsx'
import { feedback, opened, running, snapshot as shownSnapshot, waiting, type Feedback } from './panel.tsx'
import { board, preview, problems, ready, task, workspace, workspaceProjects, workspaceTasks } from './panel-data.ts'
import type { Snapshot } from './protocol.ts'

// A long title, high priority, labels and a task from another branch, at the top of the list.
const mixed = ready({ tasks: [
  task('TASK-31', 'Show a warning before an import replaces every saved filter and report layout', { priority: 'high', labels: ['usability', 'reports'] }),
  task('TASK-32', 'Sync favourite cities', { labels: ['sync'], onOtherBranch: true }),
  ...board.tasks
] })
const snapshot = (value: Snapshot = ready()) => ({ requests: { 'tasks.get': value } })
type Over = { also?: () => void }
const showing = (id: string, state: Feedback | null = null, { also }: Over = {}) => ({
  requests: { 'tasks.get': () => {
    const value = ready()
    // The panel clears these when another board arrives, so this board has to be the one shown first.
    set(shownSnapshot, value)
    set(opened, `/${id}`)
    set(feedback, state)
    also?.()
    return value
  } }
})
type Shown = ReturnType<typeof preview>
const confirming = (action: 'start' | 'worktree', over: Partial<Shown> = {}, also?: () => void) => showing('TASK-12', {
  key: '/TASK-12', kind: 'confirm', input: { project: null, id: 'TASK-12', agent: 'claude', action },
  preview: { ...preview(action === 'start'), ...over }
}, { also })
const commandCall = (command: string): Partial<Shown> => ({
  target: { kind: 'command', command },
  call: 'terminal.create\n' + JSON.stringify({ workspaceId: 'demo', title: 'TASK-12', command }, null, 2)
})
const creating = () => set(running, { root: board.root, key: '/TASK-12', text: 'Creating the worktree…' })

const made = (to: 'agent' | 'worktree'): Feedback =>
  ({ key: '/TASK-12', kind: 'done', title: 'Worktree created', text: 'The agent was given the task.', go: { token: 'preview-only', to } })

// Every scenario with an open card. panel.test.tsx renders each and looks inside the card.
export const openCards = {
  openTask: showing('TASK-12'),
  otherBranch: showing('TASK-21'),
  confirmStart: confirming('start'),
  confirmWorktreeOnly: confirming('worktree'),
  confirmCommand: confirming('start', commandCall('make task ID=TASK-12')),
  longCommand: confirming('start', commandCall(`make task ${'--with-a-long-option '.repeat(100)}`)),
  existingWorktree: confirming('start', { existing: 'task-12', canOpenExisting: true }),
  creating: confirming('start', {}, creating),
  waiting: showing('TASK-15', null, { also: () => { creating(); set(waiting, { root: board.root, key: '/TASK-15' }) } }),
  created: showing('TASK-12', made('agent')),
  createdWithoutTerminal: showing('TASK-12', made('worktree')),
  failed: showing('TASK-12', { key: '/TASK-12', kind: 'error', title: 'Could not create the worktree', message: 'A worktree named task-12 already exists.' })
}

// The panel drops the open card when another board arrives, so the workspace is the one shown first.
const opening = (value: Snapshot, key: string, also?: () => void) => ({ requests: { 'tasks.get': () => {
  set(shownSnapshot, value)
  set(opened, key)
  also?.()
  return value
} } })
const [flowers, books, bikes] = workspaceProjects
export const workspaces = {
  workspaceAll: snapshot(workspace()),
  workspaceOne: snapshot(workspace({ chosen: 'flower-shop' })),
  workspaceConfirm: opening(workspace(), 'flower-shop/TASK-1', () => set(feedback, {
    key: 'flower-shop/TASK-1', kind: 'confirm', input: { project: 'flower-shop', id: 'TASK-1', agent: 'claude', action: 'start' },
    preview: { ...preview(true), project: 'flower-shop', target: { kind: 'worktree', name: 'task-1' } }
  })),
  workspaceNotInOrca: opening(workspace({ projects: [flowers!, books!, { ...bikes!, orca: 'missing' }] }), 'bike-repair/TASK-1'),
  workspaceUnreadable: snapshot(workspace({
    projects: [flowers!, books!, { ...bikes!, statuses: [], error: 'Its folder is missing.' }],
    tasks: workspaceTasks.filter(item => item.project !== 'bike-repair')
  })),
  workspaceEmpty: snapshot(workspace({ chosen: 'bike-repair', tasks: workspaceTasks.filter(item => item.project !== 'bike-repair') }))
}

// Reached by ticking. As above, the board has to be the one shown first.
const selecting = (keys: string[], also?: () => void, value: Snapshot = ready()) => ({ requests: { 'tasks.get': () => {
  set(shownSnapshot, value)
  set(selected, keys)
  also?.()
  return value
} } })
const step = (id: string, to = 'Done') => ({ project: null, id, name: id, from: 'To Do', to })
const afterMove = ready({ tasks: board.tasks.map(item => ['TASK-12', 'TASK-15'].includes(item.id) ? { ...item, status: 'In Progress' } : item) })
const refused = { name: 'TASK-12', message: 'The board is locked.' }
export const moving = {
  selectSome: selecting(['/TASK-12', '/TASK-15']),
  selectLongTitle: selecting(['/TASK-31'], undefined, mixed),
  selectWorkspace: selecting(['flower-shop/TASK-1', 'book-shop/TASK-1'], undefined, workspace()),
  movingTasks: selecting(['/TASK-12', '/TASK-15'], () => set(progress, 'Moving 1 of 2…')),
  movedTasks: selecting([], () => set(result, { place: placeOf(board, null), text: '2 tasks moved to In Progress', undo: [step('TASK-12', 'In Progress'), step('TASK-15', 'In Progress')], failed: [] }), afterMove),
  movedSome: selecting(['/TASK-12'], () => set(result, { place: placeOf(board, null), text: 'TASK-15 moved to Done', undo: [step('TASK-15')], failed: [refused] }))
}

export default defineCheck({
  ...moving,
  ...workspaces,
  list: snapshot(),
  mixedList: snapshot(mixed),
  showDone: snapshot(ready({}, { showDone: true })),
  ...openCards,
  filtersActive: { ...snapshot(), persisted: { plugin: { filters: [{ root: '/demo/web-app', filters: { milestone: 'v:m-0' } }] } } },
  noMatches: { ...snapshot(), persisted: { plugin: { search: 'absent' } } },
  empty: snapshot(ready({ tasks: [] })),
  ...Object.fromEntries(Object.entries(problems).map(([name, value]) => [name, snapshot(value)]))
})
