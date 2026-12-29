// Selecting several tasks and moving them to one status, with Undo.
import { atom, Box, Button, Callout, Checkbox, IconButton, plugin, read, Row, Select, set, Spinner, Stack, Text } from 'orca'
import { commonStatuses, sameStatus } from './filters.ts'
import { keyOf, type Board, type Project, type Task, type TaskRef } from './protocol.ts'

/** One task to move. `from` is where Undo puts it back. */
type Step = TaskRef & { name: string; from: string; to: string }
type Failure = Step & { message: string }
type Result = {
  /** The board this is about. On another one it is not shown. */
  root: string
  text: string
  /** What Undo moves back. */
  undo?: Step[]
  failed: { name: string; message: string }[]
}

// The keys of the ticked tasks. Null while nothing is being selected.
export const selected = atom<string[] | null>(null)
export const result = atom<Result | null>(null)
// Checked by the handlers, not shown as `disabled`: disabling a focused control drops its focus.
export const progress = atom<string | null>(null)
// Changes when the tasks on screen become others, which stops a move that has not ended.
let view = 0
const MAX_REASONS = 5

/** The ticks are about the tasks on screen until now. What was moved stays, to offer Undo. */
export function forgetSelection(): void {
  view++
  set(selected, null)
}

const count = (tasks: number) => `${tasks} ${tasks === 1 ? 'task' : 'tasks'}`
const subject = (steps: Step[]) => steps.length === 1 ? steps[0]!.name : count(steps.length)

// One request per task: each gets its own answer, and none waits long enough for Orca to give up.
async function run(root: string, steps: Step[]): Promise<{ moved: Step[]; failed: Failure[]; interrupted: boolean }> {
  const mine = view
  const moved: Step[] = []
  const failed: Failure[] = []
  set(result, null)
  try {
    for (const [index, step] of steps.entries()) {
      set(progress, `Moving ${index + 1} of ${steps.length}…`)
      let failure: Failure | undefined
      try {
        await plugin.request('tasks.move', { root, project: step.project, id: step.id, status: step.to })
        moved.push(step)
      } catch (error) { failure = { ...step, message: error instanceof Error ? error.message : String(error) } }
      // The change of view is what refused this one, so its reason would say nothing.
      if (mine !== view) return { moved, failed, interrupted: true }
      if (failure) failed.push(failure)
    }
  } finally { set(progress, null) }
  return { moved, failed, interrupted: false }
}

const nameOf = (board: Board, task: Task) => board.workspace ? `${board.projects.find(project => project.key === task.project)!.name} ${task.id}` : task.id
const partly = (moved: Step[], steps: Step[], where: string) => `${moved.length} of ${count(steps.length)} moved ${where} before this was interrupted`

async function move(board: Board, tasks: Task[], to: string): Promise<void> {
  if (read(progress)) return
  const { root } = board
  const steps = tasks.filter(task => !sameStatus(task.status, to)).map(task => ({ project: task.project, id: task.id, name: nameOf(board, task), from: task.status, to }))
  const { moved, failed, interrupted } = await run(root, steps)
  const undo = moved.length ? { undo: moved } : {}
  if (interrupted) return set(result, { root, text: partly(moved, steps, `to ${to}`), ...undo, failed })
  // The ones that did not move stay ticked, to try again or to choose another status.
  set(selected, failed.length ? failed.map(keyOf) : null)
  set(result, { root, text: `${moved.length ? subject(moved) : 'No task'} moved to ${to}`, ...undo, failed })
}

async function undo(board: Board, steps: Step[]): Promise<void> {
  if (read(progress)) return
  // The board may not show the move yet. Any other status is somebody else's later change.
  const now = (step: Step) => board.tasks.find(task => keyOf(task) === keyOf(step))?.status ?? step.to
  const untouched = steps.filter(step => sameStatus(now(step), step.to) || sameStatus(now(step), step.from))
  const changed = steps.filter(step => !untouched.includes(step)).map(step => ({ ...step, message: `It is in ${now(step)} now, so it was left there.` }))
  const { moved, failed, interrupted } = await run(board.root, untouched.map(step => ({ ...step, to: step.from })))
  // What is still to be moved back can be tried again.
  const left = untouched.filter(step => !moved.some(item => keyOf(item) === keyOf(step)))
  const text = interrupted ? partly(moved, untouched, 'back') : `${moved.length ? subject(moved) : 'No task'} moved back`
  set(result, { root: board.root, text, ...(left.length ? { undo: left } : {}), failed: [...changed, ...failed] })
}

export function SelectButton() {
  const on = read(selected) !== null
  const toggle = () => {
    if (read(progress)) return
    set(selected, on ? null : [])
    set(result, null)
  }
  return <Button key="select" variant="outline" size="md" onPress={toggle}>{on ? 'Cancel' : 'Select'}</Button>
}

/** The card of a task while selecting. Its text is what the normal card shows. */
export function PickCard({ task, project, summary }: { task: Task; project: Project | null; summary: string }) {
  const key = keyOf(task)
  const picked = read(selected) ?? []
  const pick = (on: boolean) => {
    if (read(progress)) return
    // Read again: another tick may have arrived since this was drawn.
    const others = (read(selected) ?? []).filter(item => item !== key)
    set(selected, on ? [...others, key] : others)
  }
  return <Box key={`${key}:card`} border radius="md" padding="sm">
    <Checkbox key={`${key}:pick`} label={task.title} description={project ? `${project.name} · ${summary}` : summary}
      checked={picked.includes(key)} disabled={task.onOtherBranch} onChange={pick} />
  </Box>
}

/** The status to move to, and what the last move did. `shown` are the keys that search and filters leave. */
export function MovePanel({ board, shown }: { board: Board; shown: Set<string> }) {
  const picked = read(selected)
  const work = read(progress)
  const last = read(result)?.root === board.root ? read(result) : null
  const tasks = board.tasks.filter(task => picked?.includes(keyOf(task)) && !task.archived && !task.onOtherBranch)
  const hidden = tasks.filter(task => !shown.has(keyOf(task))).length
  const statuses = commonStatuses(board, tasks)
  // An empty Stack would still take a gap of the panel's.
  if (!picked && !work && !last) return null
  return <Stack gap="sm">
    {picked ? <Box border radius="md" padding="sm" gap="sm" background="muted">
      <Text size="xs" weight="medium">{`${tasks.length} selected${hidden ? `, ${hidden} of them not shown` : ''}`}</Text>
      <Select key="move" label="Move selected tasks to" labelHidden value="" placeholder="Move to…" disabled={!statuses.length}
        options={statuses.map(status => ({ value: status, label: status, disabled: tasks.every(task => sameStatus(task.status, status)) }))}
        onChange={status => move(board, tasks, status)} />
      {tasks.length && !statuses.length ? <Text muted size="xs">The projects of these tasks have no status in common.</Text> : null}
    </Box> : null}
    {work ? <Spinner label={work} /> : null}
    {last ? <Box direction="row" align="center" justify="between" gap="sm" border radius="md" padding="sm" background="muted">
      <Box grow minWidth={0}><Text>{last.text}</Text></Box>
      <Row gap="xs">
        {last.undo ? <Button variant="outline" size="sm" onPress={() => undo(board, last.undo!)}>Undo</Button> : null}
        <IconButton icon="close" label="Dismiss" variant="ghost" size="sm" onPress={() => set(result, null)} />
      </Row>
    </Box> : null}
    {last?.failed.length ? <Callout tone="danger" title={`Could not move ${count(last.failed.length)}`}>
      {last.failed.slice(0, MAX_REASONS).map(item => <Text key={item.name}>{`${item.name}: ${item.message}`}</Text>)}
      {last.failed.length > MAX_REASONS ? <Text>{`And ${last.failed.length - MAX_REASONS} more.`}</Text> : null}
    </Callout> : null}
  </Stack>
}
