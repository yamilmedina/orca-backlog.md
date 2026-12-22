export type Project = {
  /** Null for a single repository. A workspace names each of its projects. */
  key: string | null
  name: string
  path: string
  statuses: string[]
  priorities: string[]
  types: string[]
  milestones: { id: string; title: string }[]
}

export type Task = {
  project: string | null
  id: string
  title: string
  status: string
  labels: string[]
  milestone: string | null
  priority: string | null
  type: string | null
  assignees: string[]
  criteria: { done: number; total: number }
  isReady: boolean
  archived: boolean
  /** Listed by the CLI, but without a file in this checkout. */
  onOtherBranch: boolean
}

export type Board = { root: string; projects: Project[]; tasks: Task[] }

export type PluginSettings = {
  backlogPath: string
  counterStatus: string
  showDone: boolean
  startCommand: string
  dispatchPrompt: string
  agents: string
}

/** What the panel needs from the settings. */
export type PanelOptions = { showDone: boolean; agents: string[]; dispatchBlocked: boolean }

export type Problem =
  | 'no-workspace' | 'no-backlog' | 'unsupported-layout' | 'cli-missing' | 'cli-error' | 'old-version' | 'schema-error'

export type Snapshot =
  | { state: 'loading' }
  | { state: 'ready'; board: Board; options: PanelOptions }
  | { state: Problem; message: string }

export type TaskRef = { project: string | null; id: string }
export type ActionInput = TaskRef & { agent: string; action: 'start' | 'dispatch' }
export type ActionPreview = {
  token: string
  project: string
  target: { kind: 'worktree'; name: string } | { kind: 'command'; command: string }
  /** A worktree this project already has for the task, if any. It warns and blocks nothing. */
  existing?: string
  /** The exact Orca call that Confirm makes. */
  call: string
}

declare module 'orca' {
  interface PluginRequests {
    'tasks.get': { output: Snapshot }
    'tasks.open': { input: TaskRef; output: { opened: true } }
    'tasks.prepare': { input: ActionInput; output: ActionPreview }
    'tasks.confirm': { input: { token: string }; output: { created: true } }
  }
  interface PluginPanelEvents {
    /** A signal only: ask `tasks.get` for the data. */
    'tasks.changed': null
  }
}

export const OTHER_BRANCH = 'This task exists only on another branch, so it has no file here. Check out that branch to open, start or dispatch it.'
export const DISPATCH_UNAVAILABLE = 'Dispatch needs an empty Start command: a custom command creates its workspace outside Orca, so the plugin cannot target it with a prompt.'
