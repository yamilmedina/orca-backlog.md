// Made-up boards for tests and check scenarios, independent of any repository or CLI.
import type { ActionPreview, Board, Snapshot, Task } from './protocol.ts'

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
  state: 'ready', board: { ...board, ...over }, options: { showDone: false, agents: ['claude', 'codex'], dispatchBlocked: false, ...options }
})

export const problems: Record<string, Snapshot> = {
  loading: { state: 'loading' },
  noWorkspace: { state: 'no-workspace', message: 'Focus a workspace to read its Backlog.md tasks.' },
  noBacklog: { state: 'no-backlog', message: 'This repository has no Backlog.md board in backlog/ or .backlog/.' },
  unsupported: { state: 'unsupported-layout', message: 'This board keeps its configuration in backlog.config.yml, which is not supported.' },
  cliMissing: { state: 'cli-missing', message: 'Backlog CLI not found. Install Backlog.md 2.x or set backlogPath to its executable.' },
  cliError: { state: 'cli-error', message: 'Backlog CLI watch stopped (2). fixture failure' },
  oldVersion: { state: 'old-version', message: 'Backlog.md 2.x is needed. This CLI prints the 1.x format.' },
  schemaError: { state: 'schema-error', message: 'Unsupported Backlog.md response: schemaVersion 3, expected 2.' }
}

export const preview = (dispatch = false): ActionPreview => ({
  token: 'preview-only', project: 'web-app', target: { kind: 'worktree', name: 'task-12' },
  call: 'workspace.create\n' + JSON.stringify({ projectId: 'demo', name: 'task-12', agent: 'claude', ...(dispatch ? { prompt: 'Work on Backlog.md task "TASK-12".' } : {}) }, null, 2)
})
