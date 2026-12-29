export type Project = {
  /** Null for a single repository. A workspace names each of its projects. */
  key: string | null
  name: string
  path: string
  statuses: string[]
  priorities: string[]
  types: string[]
  milestones: { id: string; title: string }[]
  /** Why a workspace project cannot be read. None of its tasks are listed. */
  error?: string
  /** Every folder of a key that two folders give. */
  folders?: string[]
  /** Why a workspace project has no Orca repository to start in: none, two of this name, or one that another project matches too. */
  orca?: 'missing' | { ambiguous: string } | { shared: string }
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

/** In a workspace, `root` is the workspace folder. */
export type Board = { root: string; workspace?: true; projects: Project[]; tasks: Task[] }

export type PluginSettings = {
  backlogPath: string
  counterStatus: string
  showDone: boolean
  startCommand: string
  startPrompt: string
  agents: string
  workspacePath: string
}

/** What the panel needs from the settings. */
export type PanelOptions = {
  showDone: boolean
  agents: string[]
  /** In a workspace: the project that matches the focus, and a number that changes with the focus. */
  focus?: { seq: number; project: string | null }
}

export type Problem =
  | 'no-workspace' | 'no-backlog' | 'unsupported-layout' | 'cli-missing' | 'cli-error' | 'old-board' | 'old-workspace' | 'old-version' | 'schema-error'
  | 'workspace-error'

export type Snapshot =
  | { state: 'loading' }
  | { state: 'ready'; board: Board; options: PanelOptions }
  | { state: Problem; message: string }

export type TaskRef = { project: string | null; id: string }
/** Ids repeat across the projects of a workspace. */
export const keyOf = (task: TaskRef) => `${task.project ?? ''}/${task.id}`
/** `root` is the board the person was looking at: another one can have a task with the same id. */
export type Move = TaskRef & { root: string; status: string }
/** `start` gives the agent the task, or runs the Start command. `worktree` makes a plain worktree. */
export type ActionInput = TaskRef & { agent: string; action: 'start' | 'worktree' }
export type ActionPreview = {
  token: string
  project: string
  target: { kind: 'worktree'; name: string } | { kind: 'command'; command: string }
  /** A worktree this project already has for the task, if any. It warns and blocks nothing. */
  existing?: string
  /** The preview's token can be given to `tasks.go` to show that worktree. */
  canOpenExisting?: true
  /** The exact Orca call that Confirm makes. */
  call: string
}

declare module 'orca' {
  interface PluginRequests {
    'tasks.get': { output: Snapshot }
    'tasks.open': { input: TaskRef; output: { opened: true } }
    'tasks.prepare': { input: ActionInput; output: ActionPreview }
    /** `go` says what `tasks.go` shows for this token. It is absent when there is nothing to offer. */
    'tasks.confirm': { input: { token: string }; output: { created: true; go?: 'agent' | 'worktree' } }
    /** Changes the status in the task's file. One task, so that each has its own answer. */
    'tasks.move': { input: Move; output: { moved: true } }
    /** A token, never an id: the worker goes only where it created or found something. */
    'tasks.go': { input: { token: string }; output: { went: true } }
  }
  interface PluginPanelEvents {
    /** A signal only: ask `tasks.get` for the data. */
    'tasks.changed': null
  }
}

export const OTHER_BRANCH = 'This task exists only on another branch, so it has no file here. Check out that branch to open, start or move it.'
