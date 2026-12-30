// Selecting several tasks and moving them to one status, with Undo.
import { atom, Box, Button, Callout, IconButton, plugin, read, Row, Select, set, Spinner, Stack, Text } from 'orca'
import { commonStatuses, sameStatus } from './filters.ts'
import { keyOf, type Board, type Task, type TaskRef } from './protocol.ts'

/** One task to move. `from` is where Undo puts it back. */
type Step = TaskRef & { name: string; from: string; to: string }
type Failure = Step & { message: string }
type Result = {
  /** The list this is about. On another board or project it is not shown. */
  place: string
  text: string
  /** What Undo moves back. */
  undo?: Step[]
  failed: { name: string; message: string }[]
}

/** One list of tasks: a board, or one project of a workspace. */
export const placeOf = (board: Board, project: string | null) => JSON.stringify([board.root, project])
// The keys of the ticked tasks, in the order they were ticked.
export const selected = atom<string[]>([])
export const result = atom<Result | null>(null)
// Checked by the handlers, not shown as `disabled`: disabling a focused control drops its focus.
export const progress = atom<string | null>(null)
// Changes when the tasks on screen become others, which stops a move that has not ended.
let view = 0
const MAX_REASONS = 5

/** The ticks are about the tasks on screen until now. What was moved stays, to offer Undo. */
export function forgetSelection(): void {
  view++
  set(selected, [])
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

async function move(board: Board, place: string, tasks: Task[], to: string): Promise<void> {
  if (read(progress)) return
  const steps = tasks.filter(task => !sameStatus(task.status, to)).map(task => ({ project: task.project, id: task.id, name: nameOf(board, task), from: task.status, to }))
  const { moved, failed, interrupted } = await run(board.root, steps)
  const undo = moved.length ? { undo: moved } : {}
  if (interrupted) return set(result, { place, text: partly(moved, steps, `to ${to}`), ...undo, failed })
  // The ones that did not move stay ticked, to try again or to choose another status.
  set(selected, failed.map(keyOf))
  set(result, { place, text: `${moved.length ? subject(moved) : 'No task'} moved to ${to}`, ...undo, failed })
}

async function undo(board: Board, place: string, steps: Step[]): Promise<void> {
  if (read(progress)) return
  // The board may not show the move yet. Any other status is somebody else's later change.
  const now = (step: Step) => board.tasks.find(task => keyOf(task) === keyOf(step))?.status ?? step.to
  const untouched = steps.filter(step => sameStatus(now(step), step.to) || sameStatus(now(step), step.from))
  const changed = steps.filter(step => !untouched.includes(step)).map(step => ({ ...step, message: `It is in ${now(step)} now, so it was left there.` }))
  const { moved, failed, interrupted } = await run(board.root, untouched.map(step => ({ ...step, to: step.from })))
  // What is still to be moved back can be tried again.
  const left = untouched.filter(step => !moved.some(item => keyOf(item) === keyOf(step)))
  const text = interrupted ? partly(moved, untouched, 'back') : `${moved.length ? subject(moved) : 'No task'} moved back`
  set(result, { place, text, ...(left.length ? { undo: left } : {}), failed: [...changed, ...failed] })
}

// A task that has left this checkout keeps no tick that anyone could see or act on.
const tickedTasks = (board: Board) => board.tasks.filter(task => read(selected).includes(keyOf(task)) && !task.archived && !task.onOtherBranch)

/** The tick box of a card. Orca's Checkbox always shows its label, which here is the card itself.
 *  `stop` draws an empty square. */
export function PickButton({ board, task }: { board: Board; task: Task }) {
  const key = keyOf(task)
  const on = read(selected).includes(key) && !task.onOtherBranch
  const pick = () => {
    if (read(progress)) return
    // Read again: another tick may have arrived since this was drawn.
    const now = read(selected)
    set(selected, now.includes(key) ? now.filter(item => item !== key) : [...now, key])
  }
  return <Box shrink={false} paddingX="xs" paddingY="xs"><IconButton key={`${key}:pick`} icon={on ? 'check' : 'stop'} label={`${on ? 'Deselect' : 'Select'} ${nameOf(board, task)}`}
    variant={on ? 'solid' : 'ghost'} tone={on ? 'accent' : 'neutral'} size="xs" disabled={task.onOtherBranch} onPress={pick} /></Box>
}

/** The status to move the ticked tasks to. `shown` are the keys that search and filters leave. */
export function MoveBar({ board, place, shown }: { board: Board; place: string; shown: Set<string> }) {
  const work = read(progress)
  const tasks = tickedTasks(board)
  if (!tasks.length) return null
  const hidden = tasks.filter(task => !shown.has(keyOf(task))).length
  const statuses = commonStatuses(board, tasks)
  return <Box border radius="md" padding="sm" gap="sm" background="muted">
    <Text size="xs" weight="medium">{`${tasks.length} selected${hidden ? `, ${hidden} of them not shown` : ''}`}</Text>
    <Box direction="row" align="center" gap="sm">
      <Box grow minWidth={0}>
        <Select key="move" label="Move selected tasks to" labelHidden value="" placeholder="Move to…" disabled={!statuses.length}
          options={statuses.map(status => ({ value: status, label: status, disabled: tasks.every(task => sameStatus(task.status, status)) }))}
          onChange={status => move(board, place, tasks, status)} />
      </Box>
      <Button key="clear" variant="ghost" size="sm" onPress={() => { if (!read(progress)) set(selected, []) }}>Clear</Button>
    </Box>
    {statuses.length ? null : <Text muted size="xs">The projects of these tasks have no status in common.</Text>}
    {work ? <Spinner label={work} /> : null}
  </Box>
}

/** What the last move did, with Undo. */
export function MoveResult({ board, place }: { board: Board; place: string }) {
  const work = read(progress)
  const last = read(result)?.place === place ? read(result) : null
  // While tasks are ticked, the bar says how far it is.
  const alone = work && !tickedTasks(board).length
  // An empty Stack would still take a gap of the panel's.
  if (!alone && !last) return null
  return <Stack gap="sm">
    {alone ? <Spinner label={work} /> : null}
    {last ? <Box direction="row" align="center" justify="between" gap="sm" border radius="md" padding="sm" background="muted">
      <Box grow minWidth={0}><Text>{last.text}</Text></Box>
      <Row gap="xs">
        {last.undo ? <Button variant="outline" size="sm" onPress={() => undo(board, place, last.undo!)}>Undo</Button> : null}
        <IconButton icon="close" label="Dismiss" variant="ghost" size="sm" onPress={() => set(result, null)} />
      </Row>
    </Box> : null}
    {last?.failed.length ? <Callout tone="danger" title={`Could not move ${count(last.failed.length)}`}>
      {last.failed.slice(0, MAX_REASONS).map(item => <Text key={item.name}>{`${item.name}: ${item.message}`}</Text>)}
      {last.failed.length > MAX_REASONS ? <Text>{`And ${last.failed.length - MAX_REASONS} more.`}</Text> : null}
    </Callout> : null}
  </Stack>
}
