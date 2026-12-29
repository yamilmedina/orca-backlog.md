// What the panel and the counter show of a board. Pure: it runs in the panel and in the worker.
import type { Board, Project, Task } from './protocol.ts'

const projectOf = (board: Board, task: Task): Project | undefined => board.projects.find(project => project.key === task.project)
const finalStatus = (project: Project) => project.statuses.at(-1)
// The CLI keeps a task's own spelling, which may differ from the configured one in case.
export const sameStatus = (a: string, b: string | undefined) => a.toLowerCase() === b?.toLowerCase()
const counterStatus = (project: Project, setting: string) => setting || project.statuses.at(-2) || project.statuses[0]

export type Section = { status: string; tasks: Task[] }

/** One section per status that has tasks to show. A final status is its own project's, and hidden unless `showDone`. */
export function statusSections(board: Board, showDone: boolean): Section[] {
  const shown = board.tasks.filter(task => {
    const project = projectOf(board, task)
    return !task.archived && (showDone || !project || !sameStatus(task.status, finalStatus(project)))
  })
  // Configured statuses first. A status no config names still shows, after them.
  const statuses = new Map<string, string>()
  for (const status of [...board.projects.flatMap(project => project.statuses), ...shown.map(task => task.status)]) {
    if (!statuses.has(status.toLowerCase())) statuses.set(status.toLowerCase(), status)
  }
  return [...statuses.values()].map(status => ({ status, tasks: shown.filter(task => sameStatus(task.status, status)) })).filter(section => section.tasks.length)
}

/** The statuses that every project of `tasks` has, as the first of them spells and orders them. */
export function commonStatuses(board: Board, tasks: Task[]): string[] {
  const [first, ...others] = board.projects.filter(project => tasks.some(task => task.project === project.key))
  return first?.statuses.filter(status => others.every(project => project.statuses.some(item => sameStatus(item, status)))) ?? []
}

export function counterText(board: Board, setting: string): string {
  const total = board.tasks.filter(task => {
    const project = projectOf(board, task)
    return project && !task.archived && sameStatus(task.status, counterStatus(project, setting))
  }).length
  const names = new Set(board.projects.filter(project => !project.error).map(project => counterStatus(project, setting)))
  return `${total} ${names.size === 1 ? [...names][0] : 'tasks'}`
}

export function matchesSearch(task: Task, search: string): boolean {
  const query = search.trim().toLowerCase()
  return [task.id, task.title, ...task.labels].some(value => value.toLowerCase().includes(query))
}

export const FIELDS = ['milestone', 'priority', 'type', 'label', 'assignee'] as const
export type Field = typeof FIELDS[number]
const TITLES: Record<Field, string> = { milestone: 'Milestone', priority: 'Priority', type: 'Type', label: 'Label', assignee: 'Assignee' }

// A choice is 'all', 'none' or `v:<value>`; the prefix keeps real values from colliding with the first two.
export const ALL = 'all'
export const NONE = 'none'
const choiceOf = (value: string) => `v:${value}`

export type Filters = Record<Field, string> & { ready: boolean }
export const NO_FILTERS: Filters = { milestone: ALL, priority: ALL, type: ALL, label: ALL, assignee: ALL, ready: false }

export type FieldChoices = { field: Field; title: string; options: { value: string; label: string }[]; hasNone: boolean }
export type Choices = { fields: FieldChoices[]; ready: boolean }

// Priorities and types are compared ignoring case; everything else is exact.
const normal = (field: Field, value: string) => field === 'priority' || field === 'type' ? value.toLowerCase() : value

// Every project of a workspace numbers its own milestones, so theirs carry the key.
const milestoneOf = (project: string | null, id: string) => project === null ? id : `${project}/${id}`

function valuesOf(task: Task, field: Field): string[] {
  if (field === 'milestone') return task.milestone ? [milestoneOf(task.project, task.milestone)] : []
  if (field === 'label') return task.labels
  if (field === 'assignee') return task.assignees
  const value = task[field]
  return value ? [value] : []
}

/** The filters worth offering for `tasks`, the ones the panel can show. `nameProjects` puts the project before a milestone. */
export function filterChoices(board: Board, tasks: Task[], nameProjects = false): Choices {
  const configured = (field: Field) => field === 'priority' ? board.projects.flatMap(project => project.priorities) :
    field === 'type' ? board.projects.flatMap(project => project.types) : []
  const titles = new Map(board.projects.flatMap(project => project.milestones.map(item =>
    [milestoneOf(project.key, item.id), nameProjects ? `${project.name}: ${item.title}` : item.title])))
  const fields: FieldChoices[] = []
  for (const field of FIELDS) {
    // Maps each comparable value to the first spelling seen.
    const used = new Map<string, string>()
    let hasNone = false
    for (const task of tasks) {
      const values = valuesOf(task, field)
      if (!values.length) hasNone = true
      for (const value of values) if (!used.has(normal(field, value))) used.set(normal(field, value), value)
    }
    if (!used.size) continue
    const order = configured(field)
    const rank = (key: string) => { const index = order.findIndex(name => name.toLowerCase() === key); return index < 0 ? order.length : index }
    const options = [...used].map(([key, raw]) => ({
      key,
      label: field === 'milestone' ? titles.get(key) || key : order.find(name => name.toLowerCase() === key) ?? raw
    }))
    options.sort((a, b) => (field === 'priority' || field === 'type' ? rank(a.key) - rank(b.key) : 0) ||
      (field === 'milestone' ? a.key.localeCompare(b.key, undefined, { numeric: true }) : a.label.localeCompare(b.label, undefined, { numeric: true })))
    fields.push({ field, title: TITLES[field], options: options.map(({ key, label }) => ({ value: choiceOf(key), label })), hasNone })
  }
  return { fields, ready: tasks.length > 0 }
}

/** Remembered choices that the board no longer offers count as "all". */
export function resolveFilters(filters: Filters, choices: Choices): Filters {
  const next = { ...NO_FILTERS }
  for (const { field, options, hasNone } of choices.fields) {
    const choice = filters[field]
    if (options.some(option => option.value === choice) || (choice === NONE && hasNone)) next[field] = choice
  }
  next.ready = filters.ready && choices.ready
  return next
}

export function activeNames(filters: Filters, choices: Choices): string[] {
  const names = choices.fields.flatMap(({ field, title, options }) => filters[field] === ALL ? [] :
    [options.find(option => option.value === filters[field])?.label ?? `No ${title.toLowerCase()}`])
  return filters.ready ? [...names, 'Ready'] : names
}

export function matchesFilters(task: Task, filters: Filters): boolean {
  if (filters.ready && !task.isReady) return false
  return FIELDS.every(field => {
    const choice = filters[field]
    if (choice === ALL) return true
    const values = valuesOf(task, field)
    return choice === NONE ? !values.length : values.some(value => choiceOf(normal(field, value)) === choice)
  })
}
