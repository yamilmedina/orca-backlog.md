import {
  atom, Box, Button, Callout, Code, Collapsible, EmptyState, Input, KeyValue, List, ListItem, Markdown,
  plugin, read, Row, Select, set, Spinner, Stack, Text, type PanelContext
} from 'orca'
import { currentFilters, FiltersPanel } from './filters-panel.tsx'
import { matchesFilters, matchesSearch, statusSections } from './filters.ts'
import { forgetSelection, MovePanel, PickCard, progress, selected, SelectButton } from './move-panel.tsx'
import { keyOf, OTHER_BRANCH, type ActionInput, type ActionPreview, type Board, type PanelOptions, type Problem, type Project, type Snapshot, type Task } from './protocol.ts'

export const snapshot = atom<Snapshot>({ state: 'loading' })
const search = atom('search', '', { persist: 'plugin' })
const chosenAgent = atom('agent', '', { persist: 'plugin' })
// The project picked in a workspace. It holds until the focus changes, and is not remembered.
const picked = atom<{ seq: number; project: string | null } | null>(null)
// One task is open at a time.
export const opened = atom<string | null>(null)
// Drawn in the task it belongs to: above a long list it would be out of sight.
export type Feedback = { key: string } & (
  | { kind: 'confirm'; input: ActionInput; preview: ActionPreview }
  | { kind: 'error'; title: string; message: string }
  | { kind: 'done'; title: string; text: string; go?: { token: string; to: 'agent' | 'worktree' } })
export const feedback = atom<Feedback | null>(null)
// Separate, so opening a task to read it keeps a confirmation that is waiting.
const openError = atom<{ key: string; title: string; message: string } | null>(null)
// Checked by the handlers, not shown as `disabled`: disabling a focused control drops its focus.
const busy = atom(false)
// The confirmed call that has not ended. Orca can take a while, so the card says so.
export const running = atom<{ root: string | null; key: string; text: string } | null>(null)
// A task whose Start or Worktree only was pressed while another one was being created.
export const waiting = atom<{ root: string | null; key: string } | null>(null)
// An agent chosen during a prepare. The worker keeps whichever prepare ends last, so they take turns.
let queued: string | null = null
// Orca draws nothing past 5,000 nodes, and a closed card is 12.
const MAX_CARDS = 200
// Orca refuses a longer text, and puts a placeholder where a longer value was.
const MAX_TEXT = 16_384
const MAX_VALUE = 1024

const titles: Record<Problem, string> = {
  'no-workspace': 'No workspace selected', 'no-backlog': 'No Backlog.md found', 'unsupported-layout': 'Board layout not supported',
  'cli-missing': 'Backlog CLI not found', 'cli-error': 'Could not read tasks', 'old-board': 'This board needs an upgrade', 'old-workspace': 'This workspace needs an upgrade', 'old-version': 'Backlog.md 2.1 or newer is needed',
  'schema-error': 'Unsupported Backlog response', 'workspace-error': 'Workspace folder not usable'
}

const upgradeIn = (where: string) =>
  `Commit your work, then run this in ${where} with Backlog.md 2.1 or newer:\n\n\`\`\`sh\nbacklog task list --plain\n\`\`\`\n\nReview the changes and commit them.`

// What to do about it, for the states where the person has something to run.
const steps: Partial<Record<Problem, string>> = {
  'cli-missing': 'Install Backlog.md 2.1 or newer, or set **backlogPath** to the absolute path of its executable in the plugin settings.',
  'old-board': upgradeIn('the repository'), 'old-workspace': upgradeIn('the workspace folder'),
  'old-version': '```sh\nnpm install -g backlog.md\n```\n\nThen focus another repository and come back. Or set **backlogPath** in the plugin settings to a newer one.'
}

const isHigh = (task: Task) => task.priority?.toLowerCase() === 'high'
const agentFor = (options: PanelOptions) => options.agents.includes(read(chosenAgent)) ? read(chosenAgent) : options.agents[0]
const rootOf = (value: Snapshot) => value.state === 'ready' ? value.board.root : null
const seqOf = (value: Snapshot) => value.state === 'ready' ? value.options.focus?.seq : undefined
const shorten = (text: string, max: number) => text.length > max ? `${text.slice(0, max - 1)}…` : text
// A press that has to be ignored says so, unless the task's own progress line already does.
function isWaiting(key: string): boolean {
  if (!read(busy)) return false
  const work = read(running)
  const root = rootOf(read(snapshot))
  if (work && !(work.key === key && work.root === root)) set(waiting, { root, key })
  return true
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/** The project shown alone, or null for all of them and for a single repository. */
function chosenProject(board: Board, options: PanelOptions): Project | null {
  const choice = read(picked)
  const key = options.focus && (choice?.seq === options.focus.seq ? choice.project : options.focus.project)
  return (key && board.projects.find(project => project.key === key)) || null
}

function ProjectChoice({ board, options, value }: { board: Board; options: PanelOptions; value: string | null }) {
  // What the panel can list, whichever project is chosen.
  const open = statusSections(board, options.showDone).flatMap(section => section.tasks)
  const choose = (next: string) => {
    if (read(progress)) return
    set(picked, { seq: options.focus!.seq, project: next === 'all' ? null : next.slice(2) })
    forgetSelection()
    set(opened, null)
    set(feedback, null)
    set(openError, null)
  }
  return <Select key="project" label="Project" labelHidden value={value === null ? 'all' : `p:${value}`} onChange={choose} options={[
    { value: 'all', label: `All projects (${open.length})` },
    ...board.projects.map(project => ({ value: `p:${project.key}`, label: `${project.name} (${project.error ? 'cannot be read' : open.filter(task => task.project === project.key).length})` }))
  ]} />
}

function show(next: Snapshot): void {
  // Ids repeat across boards, so nothing about a task may carry over to another one. Nor to another focus.
  if (rootOf(read(snapshot)) !== rootOf(next) || seqOf(read(snapshot)) !== seqOf(next)) {
    forgetSelection()
    set(opened, null)
    set(feedback, null)
    set(openError, null)
  }
  set(snapshot, next)
}

// Orca allows 120 panel requests in 10 seconds. This spacing lets signals use 50 of them.
const SPACING_MS = 200
const RETRY_DELAY_MS = 500
const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

export function setup(ctx: PanelContext): void {
  let asking = false
  let signalled = false
  let lastAsked = 0
  const ask = async () => {
    const early = lastAsked + SPACING_MS - Date.now()
    // No timer when none is due, so the first board is asked for before the first draw settles.
    if (early > 0) await wait(early)
    lastAsked = Date.now()
    return plugin.request('tasks.get')
  }
  const failure = (error: unknown): Snapshot => ({ state: 'cli-error', message: message(error) })
  const load = () => ask().catch(async error => {
    // Retried once, so that one failed read does not replace a board, its open task and confirmation.
    await wait(RETRY_DELAY_MS)
    return ask().catch(failure)
  })
  // Orca drops a post over 256 KiB, so the worker only signals and the board comes as an answer.
  // One request at a time: signals that arrive meanwhile are covered by one more afterwards.
  const refresh = async () => {
    signalled = true
    if (asking) return
    asking = true
    while (signalled && !ctx.signal.aborted) {
      signalled = false
      const next = await load()
      if (!ctx.signal.aborted) show(next)
    }
    asking = false
  }
  ctx.subscriptions.push(plugin.on('tasks.changed', () => void refresh()))
  void refresh()
}

// Opening or going somewhere. An error that arrives after another board did is not about this one.
async function visit(key: string, title: string, request: () => Promise<unknown>): Promise<void> {
  const root = rootOf(read(snapshot))
  set(openError, null)
  try { await request() }
  catch (error) { if (rootOf(read(snapshot)) === root) set(openError, { key, title, message: message(error) }) }
}

const openTask = (task: Task) => visit(keyOf(task), 'Could not open the task', () => plugin.request('tasks.open', { project: task.project, id: task.id }))
const goTo = (key: string, token: string, to: 'agent' | 'worktree') => visit(key, `Could not go to the ${to}`, () => plugin.request('tasks.go', { token }))

async function prepare(input: ActionInput): Promise<void> {
  if (read(busy)) return
  const key = keyOf(input)
  const root = rootOf(read(snapshot))
  set(busy, true)
  set(openError, null)
  // A confirmation being replaced stays on screen, so its focused control is not removed.
  const shown = read(feedback)
  if (!(shown?.kind === 'confirm' && shown.key === key)) set(feedback, null)
  try {
    const preview = await plugin.request('tasks.prepare', input)
    if (rootOf(read(snapshot)) === root) set(feedback, { key, kind: 'confirm', input, preview })
  } catch (error) {
    if (rootOf(read(snapshot)) === root) set(feedback, { key, kind: 'error', title: 'Could not prepare the action', message: message(error) })
  } finally { set(busy, false) }
  const agent = queued
  queued = null
  if (agent && agent !== input.agent && rootOf(read(snapshot)) === root) await prepare({ ...input, agent })
}

function chooseAgent(input: ActionInput, agent: string): void {
  if (read(running)) return
  set(chosenAgent, agent)
  if (read(busy)) queued = agent
  else void prepare({ ...input, agent })
}

async function confirm(input: ActionInput, preview: ActionPreview): Promise<void> {
  if (read(busy)) return
  const key = keyOf(input)
  const root = rootOf(read(snapshot))
  const worktree = preview.target.kind === 'worktree'
  set(busy, true)
  set(running, { root, key, text: worktree ? 'Creating the worktree…' : 'Running the command…' })
  try {
    const { go } = await plugin.request('tasks.confirm', { token: preview.token })
    if (rootOf(read(snapshot)) === root) set(feedback, {
      key, kind: 'done', ...(go ? { go: { token: preview.token, to: go } } : {}), title: worktree ? 'Worktree created' : 'Command started',
      text: !worktree ? 'It runs in a terminal of the main workspace.' : input.action === 'start' ? 'The agent was given the task.' : "The task's status was not changed."
    })
  } catch (error) {
    if (rootOf(read(snapshot)) === root) set(feedback, { key, kind: 'error', title: worktree ? 'Could not create the worktree' : 'Could not run the command', message: message(error) })
  } finally { set(busy, false); set(running, null); set(waiting, null) }
}

function GoButton({ to, onPress }: { to: 'agent' | 'worktree'; onPress: () => unknown }) {
  // The Row keeps the button its own width, under the callout's text.
  return <Row><Button variant="outline" size="sm" onPress={onPress}>{`Go to ${to}`}</Button></Row>
}

function Confirmation({ value, agents }: { value: Extract<Feedback, { kind: 'confirm' }>; agents: string[] }) {
  const { preview, input } = value
  const { target } = preview
  const work = read(running)
  const [title, effect] = target.kind === 'command' ? ['Run the Start command?', 'Runs your Start command. The plugin gives the agent no prompt.']
    : input.action === 'start' ? ['Start this task?', 'Creates a worktree and gives the agent the task.']
      : ['Create a worktree only?', 'Creates a worktree and opens the agent without the task.']
  const command = target.kind === 'command' ? target.command : ''
  // Leaving drops the confirmation. Not while it is being created.
  const goToExisting = () => {
    if (read(busy)) return
    set(feedback, null)
    return goTo(value.key, preview.token, 'worktree')
  }
  return <Stack gap="sm">
    <Text weight="semibold">{title}</Text>
    <Text size="xs">{effect}</Text>
    <KeyValue items={[{ label: 'Project', value: preview.project },
      target.kind === 'worktree' ? { label: 'Worktree', value: target.name } : { label: 'Command', value: shorten(command, MAX_VALUE), code: true }]} />
    {command.length > MAX_VALUE ? <Text muted size="xs">{`Shortened here: the command is ${command.length} characters. Details shows the call.`}</Text> : null}
    {preview.existing ? <Callout tone="warning">
      <Text>{`This project already has a worktree named ${preview.existing}. This creates another.`}</Text>
      {preview.canOpenExisting ? <GoButton to="worktree" onPress={goToExisting} /> : null}
    </Callout> : null}
    {/* A confirmation is only valid for the call it showed, so another agent needs a new one. */}
    <Select label="Agent" value={input.agent} options={agents.map(agent => ({ value: agent, label: agent }))}
      onChange={agent => chooseAgent(input, agent)} />
    <Collapsible title="Details">
      {preview.call.length > MAX_TEXT ? <Text muted size="xs">{`Shortened for display: the full call is ${preview.call.length} characters. The call that is made is complete.`}</Text> : null}
      <Code block>{shorten(preview.call, MAX_TEXT)}</Code>
    </Collapsible>
    {work?.key === value.key ? <Spinner label={work.text} /> : null}
    <Row gap="sm" wrap>
      <Button variant="solid" tone="accent" size="sm" onPress={() => confirm(input, preview)}>{target.kind === 'worktree' ? 'Create worktree' : 'Run command'}</Button>
      <Button variant="ghost" size="sm" onPress={() => { if (!read(busy)) set(feedback, null) }}>Cancel</Button>
    </Row>
  </Stack>
}

function TaskDetails({ task, board, options }: { task: Task; board: Board; options: PanelOptions }) {
  const key = keyOf(task)
  const project = board.projects.find(item => item.key === task.project)!
  const agent = agentFor(options)
  const result = read(feedback)?.key === key ? read(feedback) : null
  const failedOpen = read(openError)?.key === key ? read(openError) : null
  // What the card's muted line leaves out.
  const facts = [
    project.milestones.find(item => item.id === task.milestone)?.title ?? task.milestone, isHigh(task) ? null : task.priority,
    task.criteria.total ? `${task.criteria.done}/${task.criteria.total} checks` : null
  ].filter(Boolean).join(' · ')
  const worktreeOnly = () => {
    if (isWaiting(key)) return
    return prepare({ project: task.project, id: task.id, agent: agent!, action: 'worktree' })
  }
  return <Stack gap="sm">
    {facts ? <Text muted size="xs">{facts}</Text> : null}
    {task.onOtherBranch ? <Callout tone="warning">{OTHER_BRANCH}</Callout> : null}
    {project.orca === 'missing' ? <Callout tone="warning" title={`Add ${project.name} to Orca`}>Orca has no repository for this project, so there is nowhere to create a worktree.</Callout>
      : project.orca ? <Callout tone="warning">{'shared' in project.orca ? `Two projects match the Orca repository ${project.orca.shared}. Rename it to match one project's folder.`
        : `More than one Orca repository is named ${project.orca.ambiguous}. Rename one.`}</Callout> : null}
    <Row gap="sm" wrap>
      <Button variant="ghost" size="sm" disabled={task.onOtherBranch || !agent || Boolean(project.orca)} onPress={worktreeOnly}>Worktree only</Button>
      <Button variant="ghost" size="sm" disabled={task.onOtherBranch} onPress={() => openTask(task)}>Open</Button>
    </Row>
    {!agent ? <Text muted size="xs">No accepted agents in the Agents setting.</Text> : null}
    {failedOpen ? <Callout tone="danger" title={failedOpen.title}>{failedOpen.message}</Callout> : null}
    {result?.kind === 'confirm' ? <Confirmation value={result} agents={options.agents} /> : null}
    {result?.kind === 'error' ? <Callout tone="danger" title={result.title}>{result.message}</Callout> : null}
    {result?.kind === 'done' ? <Callout tone="success" title={result.title}>
      <Text>{result.text}</Text>
      {result.go ? <GoButton to={result.go.to} onPress={() => goTo(key, result.go!.token, result.go!.to)} /> : null}
    </Callout> : null}
  </Stack>
}

// The muted line of a card.
const summaryOf = (task: Task, project: Project) =>
  [task.id, isHigh(task) ? 'high' : null, ...task.labels, task.onOtherBranch ? 'other branch' : null, project.orca === 'missing' ? 'not in Orca' : null].filter(Boolean).join(' · ')

// A pressable row cannot hold controls, so Start stands beside it, not in it.
function taskCard(task: Task, board: Board, options: PanelOptions, named: boolean) {
  const key = keyOf(task)
  const open = read(opened) === key
  const agent = agentFor(options)
  const project = board.projects.find(item => item.key === task.project)!
  if (read(selected)) return <PickCard key={`${key}:pick-card`} task={task} project={named ? project : null} summary={summaryOf(task, project)} />
  const toggle = () => {
    set(opened, open ? null : key)
    if (open) { set(feedback, null); set(openError, null) }
  }
  const startHere = () => {
    if (isWaiting(key)) return
    set(opened, key)
    return prepare({ project: task.project, id: task.id, agent: agent!, action: 'start' })
  }
  const work = read(running)
  const result = read(feedback)
  // The confirmation shows the spinner above its buttons; this is for when it is not on screen.
  const workHere = work?.key === key && work.root === board.root && !(open && result?.kind === 'confirm' && result.key === key)
  const blocked = read(waiting)
  const summary = summaryOf(task, project)
  return <Box key={`${key}:card`} border radius="md" padding="xs" gap="sm">
    <Box direction="row" align="start">
      <Box grow minWidth={0}>
        {/* ListItem is the one focusable control whose text wraps. Titles elsewhere are cut to a line. */}
        <List label={task.id}>
          <ListItem key={key} icon={open ? 'collapse' : 'next'} current={open} onPress={toggle}>
            <Text weight="medium">{task.title}</Text>
            <Text muted size="xs">{named ? <Text size="xs" weight="medium">{project.name}</Text> : null}{named ? ` · ${summary}` : summary}</Text>
          </ListItem>
        </List>
      </Box>
      {/* The one Start, here open or closed: a button that moves or is replaced loses focus.
          paddingX and the card's padding give it the inset the title has on the left. */}
      <Box shrink={false} paddingX="sm" paddingY="xs">
        <Button key={`${key}:start`} variant={open && !project.orca ? 'solid' : 'outline'} tone="accent" size="sm" disabled={task.onOtherBranch || !agent || Boolean(project.orca)} onPress={startHere}>Start</Button>
      </Box>
    </Box>
    {open ? <Box key={`${key}:open`} paddingX="sm" paddingY="xs">
      <TaskDetails task={task} board={board} options={options} />
    </Box> : null}
    {/* Outside the details, so closing the card does not hide it. */}
    {workHere ? <Box paddingX="sm" paddingY="xs"><Spinner label={work.text} /></Box> : null}
    {work && blocked?.key === key && blocked.root === board.root
      ? <Box paddingX="sm" paddingY="xs"><Text tone="warning" size="xs">Another task is still being set up. Press again when it has finished.</Text></Box> : null}
  </Box>
}

export default function Panel() {
  const value = read(snapshot)
  if (value.state === 'loading') return <EmptyState title="Loading Backlog.md…" />
  if (value.state !== 'ready') {
    const next = steps[value.state]
    return <Stack gap="md">
      <EmptyState title={titles[value.state]} description={value.message} />
      {next ? <Markdown content={next} /> : null}
    </Stack>
  }
  const { board, options } = value
  const query = read(search)
  const one = chosenProject(board, options)
  // Everything below a chosen project sees a board of that project alone.
  const view = one ? { ...board, projects: [one], tasks: board.tasks.filter(task => task.project === one.key) } : board
  const named = Boolean(board.workspace) && !one
  const sections = statusSections(view, options.showDone)
  const current = currentFilters(view, sections.flatMap(section => section.tasks), named)
  const unreadable = view.projects.filter(project => project.error)
  const shown = sections
    .map(section => ({ status: section.status, tasks: section.tasks.filter(task => matchesSearch(task, query) && matchesFilters(task, current.filters)) }))
    .filter(section => section.tasks.length)
  let room = MAX_CARDS
  const drawn = shown.map(section => {
    const tasks = section.tasks.slice(0, room)
    room -= tasks.length
    return { status: section.status, total: section.tasks.length, tasks }
  })
  const total = shown.reduce((sum, section) => sum + section.tasks.length, 0)
  return <Stack gap="md">
    {board.workspace ? <ProjectChoice board={board} options={options} value={one?.key ?? null} /> : null}
    <Box direction="row" align="center" gap="sm">
      <Box grow minWidth={0}>
        <Input key="search" label="Search tasks" labelHidden type="search" placeholder="Search tasks" value={query} onChange={text => set(search, text)} />
      </Box>
      {sections.length || read(selected) ? <SelectButton /> : null}
    </Box>
    <FiltersPanel root={board.root} current={current} />
    <MovePanel board={board} shown={new Set(drawn.flatMap(section => section.tasks.map(keyOf)))} />
    {unreadable.map(project => <Callout key={`${project.key}:unreadable`} tone="warning" title={`Could not read ${project.name}`}>
      {`${project.error} The other projects are shown.`}
    </Callout>)}
    {shown.length || one?.error ? null : sections.length
      ? <EmptyState title="No matching tasks" description="Change the search or clear the filters." />
      : <EmptyState title="No tasks to show" description={one ? `This project has no ${options.showDone ? 'active' : 'open'} tasks.`
        : options.showDone ? 'This board has no active tasks.' : 'Tasks in the last status are hidden unless Show done is enabled.'} />}
    {drawn.map(section => <Collapsible key={section.status} title={section.status} description={String(section.total)} defaultOpen>
      <Stack gap="sm">{section.tasks.map(task => taskCard(task, board, options, named))}</Stack>
    </Collapsible>)}
    {total > MAX_CARDS ? <Text muted size="xs">{`Showing ${MAX_CARDS} of ${total} tasks. Search or filter to see the others.`}</Text> : null}
  </Stack>
}
