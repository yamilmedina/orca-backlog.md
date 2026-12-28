// Made-up boards for tests and check scenarios, independent of any repository or CLI.
import type { ActionPreview, Board, Project, Snapshot, Task } from './protocol.ts'

export const task = (id: string, title: string, over: Partial<Task> = {}): Task => ({
  project: null, id, title, status: 'To Do', labels: [], milestone: null, priority: null, type: null, assignees: [],
  criteria: { done: 0, total: 0 }, isReady: true, archived: false, onOtherBranch: false, ...over
})

export const board: Board = {
  root: '/demo/web-app',
  projects: [{
    key: null, name: 'web-app', path: '/demo/web-app', statuses: ['To Do', 'In Progress', 'In Review', 'Done'],
    priorities: ['High', 'Medium', 'Low'], types: ['bug', 'feature'],
    milestones: [{ id: 'm-0', title: 'Public beta' }, { id: 'm-1', title: 'Reporting' }]
  }],
  tasks: [
    task('TASK-12', 'Add login rate limit', { priority: 'high', labels: ['security'], milestone: 'm-0', type: 'feature', criteria: { done: 0, total: 3 } }),
    task('TASK-15', 'Export reports as CSV', { labels: ['reports'], milestone: 'm-1', type: 'bug' }),
    task('TASK-16', 'Remember the last used filters between sessions', { priority: 'low', labels: ['usability'], milestone: 'm-0', assignees: ['@ana'], isReady: false }),
    task('TASK-18', 'Improve search hints', { status: 'In Progress', labels: ['usability'], milestone: 'm-0', criteria: { done: 1, total: 3 } }),
    task('TASK-21', 'Cache weather forecasts', { status: 'In Progress', priority: 'medium', labels: ['performance'], onOtherBranch: true }),
    task('TASK-30', 'Archive old exports', { status: 'Done' })
  ]
}

export const ready = (over: Partial<Board> = {}, options: Partial<Extract<Snapshot, { state: 'ready' }>['options']> = {}): Snapshot => ({
  state: 'ready', board: { ...board, ...over }, options: { showDone: false, agents: ['claude', 'codex'], ...options }
})

const shop = (key: string, over: Partial<Project> = {}): Project => ({
  key, name: key, path: `/demo/shops/${key}`, statuses: ['To Do', 'In Progress', 'Done'], priorities: ['High', 'Medium', 'Low'], types: ['bug', 'feature'],
  milestones: [{ id: 'm-0', title: 'Spring opening' }], ...over
})
const of = (project: string) => (id: string, title: string, over: Partial<Task> = {}) => task(id, title, { project, ...over })
const flower = of('flower-shop')
const books = of('book-shop')
const bikes = of('bike-repair')

export const workspaceProjects = [shop('flower-shop'), shop('book-shop'), shop('bike-repair', { milestones: [{ id: 'm-0', title: 'Online booking' }] })]
export const workspaceTasks = [
  flower('TASK-1', 'Add a spring bouquet page', { priority: 'high', labels: ['shop'], milestone: 'm-0', criteria: { done: 0, total: 3 } }),
  flower('TASK-2', 'Show delivery days before checkout', { labels: ['website'] }),
  flower('TASK-3', 'Fix the opening hours on the contact page'),
  books('TASK-1', 'List signed copies on their own shelf', { priority: 'high' }),
  books('TASK-2', 'Add a reading club sign-up form', { status: 'In Progress', labels: ['website'] }),
  books('TASK-3', 'Print gift receipts without prices', { status: 'Done' }),
  bikes('TASK-1', 'Let customers book a repair slot', { labels: ['booking'], milestone: 'm-0' }),
  bikes('TASK-2', 'Text the customer when the bike is ready', { status: 'In Progress', labels: ['messages'] })
]

/** A workspace of three made-up shops. `chosen` is the project that matches the focus. */
export const workspace = (over: { projects?: Project[]; tasks?: Task[]; chosen?: string | null; seq?: number; showDone?: boolean } = {}): Snapshot => ({
  state: 'ready',
  board: { root: '/demo/shops', workspace: true, projects: over.projects ?? workspaceProjects, tasks: over.tasks ?? workspaceTasks },
  options: { showDone: over.showDone ?? false, agents: ['claude', 'codex'], focus: { seq: over.seq ?? 1, project: over.chosen ?? null } }
})

export const problems: Record<string, Snapshot> = {
  loading: { state: 'loading' },
  noWorkspace: { state: 'no-workspace', message: 'Focus a workspace to read its Backlog.md tasks.' },
  noBacklog: { state: 'no-backlog', message: 'This repository has no Backlog.md board in backlog/ or .backlog/.' },
  unsupported: { state: 'unsupported-layout', message: 'This board keeps its configuration in backlog.config.yml, which is not supported.' },
  cliMissing: { state: 'cli-missing', message: 'Backlog CLI not found. Install Backlog.md 2.1 or newer or set backlogPath to its executable.' },
  cliError: { state: 'cli-error', message: 'Backlog CLI watch stopped (2). fixture failure' },
  oldBoard: { state: 'old-board', message: 'It uses the Backlog.md 1.x format. The plugin needs Backlog.md 2.1 or newer.' },
  oldVersion: { state: 'old-version', message: 'Update it:' },
  schemaError: { state: 'schema-error', message: 'Unsupported Backlog.md response: schemaVersion 4, expected 3.' },
  oldWorkspace: { state: 'old-workspace', message: 'The workspace folder uses the Backlog.md 1.x format. The plugin needs Backlog.md 2.1 or newer.' },
  workspaceError: { state: 'workspace-error', message: '/demo/shops is not a Backlog.md workspace: its config.yml lists no projects. Check the Workspace folder setting.' }
}

export const preview = (prompt = false): ActionPreview => ({
  token: 'preview-only', project: 'web-app', target: { kind: 'worktree', name: 'task-12' },
  call: 'workspace.create\n' + JSON.stringify({ projectId: 'demo', name: 'task-12', agent: 'claude', ...(prompt ? { prompt: 'Work on Backlog.md task "TASK-12".' } : {}) }, null, 2)
})
