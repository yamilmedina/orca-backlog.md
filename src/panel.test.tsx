import { assert, hostError, mockHost, mount, test, type MockRequests } from 'orca/testing'
import { setTimeout as delay } from 'node:timers/promises'
import * as panel from './panel.tsx'
import scenarios, { openCards, workspaces } from './panel.check.ts'
import { board, preview, problems, ready, task, workspace, workspaceProjects, workspaceTasks } from './panel-data.ts'
import type { Snapshot } from './protocol.ts'

type View = Awaited<ReturnType<typeof mount>>

// What the stand-in worker holds now. The panel is only told that it changed.
let served: Snapshot

function draw(snapshot: Snapshot = ready(), requests: MockRequests = {}) {
  served = snapshot
  return mount(panel, { host: mockHost({ requests: { 'tasks.get': () => served, ...requests } }) })
}

function signal(view: View, snapshot: Snapshot) {
  served = snapshot
  return view.post('tasks.changed', null)
}

// Signals, then waits past the spacing between requests until the answer is drawn.
async function publish(view: View, snapshot: Snapshot) {
  await signal(view, snapshot)
  await rest(view, 250)
}

async function clean(view: View) {
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
}

const rows = (view: View) => view.findAll({ type: 'ListItem' }).map(item => item.key)
const row = (id: string) => ({ type: 'ListItem', testId: `/${id}` })
const card = (view: View, id: string) => view.find({ type: 'Box', testId: `/${id}:card` })
const details = (view: View, id: string) => view.find({ type: 'Box', testId: `/${id}:open` })
const start = (id: string) => ({ type: 'Button', testId: `/${id}:start` })
const button = (text: string) => ({ type: 'Button', text })
const inputs = (view: View, name: string) => view.host.callsOf('plugin.request').filter(call => (call as { name: string }).name === name).map(call => (call as { input: unknown }).input)

test('draws one bordered card per task, with its title, a muted line and Start', async () => {
  const long = 'Show a warning before an import replaces every saved filter and report layout'
  const view = await draw(ready({ tasks: [...board.tasks, task('TASK-31', long, { priority: 'High', labels: ['usability', 'reports'] })] }))
  assert.deepEqual(view.findAll({ type: 'Collapsible' }).filter(item => item.label !== 'Filters').map(item => [item.label, item.props.description]), [['To Do', '4'], ['In Progress', '2']])
  assert.deepEqual(rows(view), ['/TASK-12', '/TASK-15', '/TASK-16', '/TASK-31', '/TASK-18', '/TASK-21'])
  assert.equal(card(view, 'TASK-12')!.props.border, true)
  assert.equal(view.find(row('TASK-12'))!.text, 'Add login rate limit TASK-12 · high · security')
  assert.equal(view.find(row('TASK-31'))!.text, `${long} TASK-31 · high · usability · reports`)
  assert.equal(view.find({ type: 'Text', text: long })!.props.truncate, undefined)
  // Medium and low priority are left for the open card.
  assert.equal(view.find(row('TASK-21'))!.text, 'Cache weather forecasts TASK-21 · performance · other branch')
  for (const item of view.findAll({ type: 'ListItem' })) {
    const action = view.find(start(item.key!.slice(1)))!
    assert.deepEqual([action.text, action.props.variant, action.disabled], ['Start', 'outline', item.key === '/TASK-21'])
    // A pressable row cannot hold controls.
    assert.ok(!action.path.startsWith(item.path))
  }
  await publish(view, ready({}, { showDone: true }))
  assert.ok(view.find(row('TASK-30')))
  await clean(view)
})

test('opens one card at a time and closes it on a second press', async () => {
  const view = await draw()
  await view.press(row('TASK-12'))
  assert.equal(view.find(row('TASK-12'))!.props.current, true)
  assert.match(details(view, 'TASK-12')!.text, /^Public beta · 0\/3 checks Worktree only Open$/)
  assert.equal(view.findAll(start('TASK-12')).length, 1)
  assert.equal(view.find(start('TASK-12'))!.props.variant, 'solid')
  await view.press(row('TASK-16'))
  assert.equal(details(view, 'TASK-12'), null)
  assert.equal(view.find(start('TASK-12'))!.props.variant, 'outline')
  assert.match(details(view, 'TASK-16')!.text, /^Public beta · low /)
  await view.press(row('TASK-16'))
  assert.equal(details(view, 'TASK-16'), null)
  assert.equal(view.find(row('TASK-16'))!.props.current, false)
  await clean(view)
})

test('opens the card and asks for confirmation from the closed Start, creating nothing', async () => {
  const view = await draw(ready(), { 'tasks.prepare': preview() })
  await view.press(start('TASK-15'))
  assert.match(details(view, 'TASK-15')!.text, /Start this task\?/)
  assert.equal(view.findAll(start('TASK-15')).length, 1)
  assert.deepEqual(inputs(view, 'tasks.prepare'), [{ project: null, id: 'TASK-15', agent: 'claude', action: 'start' }])
  assert.deepEqual(inputs(view, 'tasks.confirm'), [])
  await clean(view)
})

test('explains why a task from another branch cannot be opened or started', async () => {
  const view = await draw()
  await view.press(row('TASK-21'))
  assert.ok(view.find({ type: 'Callout', text: /only on another branch.*open, start or move/ }))
  for (const query of [start('TASK-21'), button('Worktree only'), button('Open')]) assert.equal(view.find(query)!.disabled, true)
  await clean(view)
})

test('opens the file of the open task', async () => {
  const view = await draw(ready(), { 'tasks.open': { opened: true } })
  await view.press(row('TASK-12'))
  await view.press(button('Open'))
  assert.deepEqual(inputs(view, 'tasks.open'), [{ project: null, id: 'TASK-12' }])
  await clean(view)
})

test('confirms in the open task, prepares again for another agent, then creates', async () => {
  const view = await draw(ready(), { 'tasks.prepare': preview(), 'tasks.confirm': { created: true } })
  await view.press(row('TASK-12'))
  await view.press(start('TASK-12'))
  const open = details(view, 'TASK-12')!
  assert.match(open.text, /Start this task\?/)
  assert.deepEqual(view.find({ type: 'KeyValue' })!.props.items, [{ label: 'Project', value: 'web-app' }, { label: 'Worktree', value: 'task-12' }])
  assert.equal(view.find({ type: 'Code' }), null)
  await view.toggle({ type: 'Collapsible', label: 'Details' })
  assert.match(view.find({ type: 'Code' })!.text, /workspace\.create/)
  await view.select({ type: 'Select', label: 'Agent' }, 'codex')
  assert.deepEqual(inputs(view, 'tasks.prepare'), [
    { project: null, id: 'TASK-12', agent: 'claude', action: 'start' }, { project: null, id: 'TASK-12', agent: 'codex', action: 'start' }])
  await view.press(button('Create worktree'))
  assert.deepEqual(inputs(view, 'tasks.confirm'), [{ token: 'preview-only' }])
  assert.ok(view.find({ type: 'Callout', label: 'Worktree created' }))
  assert.equal(view.find(button('Create worktree')), null)
  await clean(view)
})

// Focus stays only on an element that is neither replaced nor disabled.
test('keeps one Start in the card header, the same element open or closed', async () => {
  const view = await draw(ready(), { 'tasks.prepare': preview() })
  const closed = view.find(start('TASK-15'))!
  await view.press(start('TASK-15'))
  for (const open of [true, false]) {
    const now = view.findAll(start('TASK-15'))
    assert.deepEqual(now.map(item => [item.path, item.props.variant]), [[closed.path, open ? 'solid' : 'outline']])
    assert.ok(!now[0]!.path.startsWith(details(view, 'TASK-15')?.path ?? 'none'))
    if (open) await view.press(row('TASK-15'))
  }
  await clean(view)
})

const controls = [button('Worktree only'), button('Create worktree'), button('Cancel'), { type: 'Select', label: 'Agent' }]

test('disables nothing while it prepares or creates, and ignores presses meanwhile', async () => {
  let slow = false
  const answer = async <T,>(value: T) => { if (slow) await delay(150); return value }
  const view = await draw(ready(), { 'tasks.prepare': () => answer(preview()), 'tasks.confirm': () => answer({ created: true }) })
  await view.press(start('TASK-12'))
  slow = true
  for (const [act, prepares, confirms] of [[() => view.press(button('Worktree only')), 2, 0], [() => view.press(button('Create worktree')), 2, 1]] as const) {
    const pending = act()
    await delay(30)
    for (const query of [start('TASK-12'), start('TASK-15'), ...controls]) assert.equal(view.find(query)!.disabled, false, JSON.stringify(query))
    const others = [start('TASK-12'), button('Worktree only'), button('Create worktree'), button('Cancel')].map(query => view.press(query))
    await Promise.all([pending, ...others])
    await delay(400)
    await view.settled()
    assert.equal(inputs(view, 'tasks.prepare').length, prepares)
    assert.equal(inputs(view, 'tasks.confirm').length, confirms)
  }
  assert.ok(view.find({ type: 'Callout', label: 'Worktree created' }))
  await clean(view)
})

test('starts nothing from a closed Start while another action is being prepared', async () => {
  const view = await draw(ready(), { 'tasks.prepare': async () => { await delay(150); return preview() } })
  const first = view.press(start('TASK-12'))
  await delay(30)
  await Promise.all([first, view.press(start('TASK-15'))])
  await delay(300)
  await view.settled()
  assert.deepEqual(inputs(view, 'tasks.prepare'), [{ project: null, id: 'TASK-12', agent: 'claude', action: 'start' }])
  assert.equal(details(view, 'TASK-15'), null)
  assert.match(details(view, 'TASK-12')!.text, /Start this task\?/)
  await clean(view)
})

test('prepares for the last agent chosen, one call at a time', async () => {
  let running = 0
  let most = 0
  const view = await draw(ready({}, { agents: ['claude', 'codex', 'gemini'] }), {
    'tasks.prepare': async () => { most = Math.max(most, ++running); await delay(100); running--; return preview() }
  })
  await view.press(start('TASK-12'))
  const agent = { type: 'Select', label: 'Agent' }
  const first = view.select(agent, 'codex')
  await delay(30)
  await Promise.all([first, view.select(agent, 'gemini')])
  await delay(400)
  await view.settled()
  assert.equal(most, 1)
  assert.deepEqual(inputs(view, 'tasks.prepare').map(input => (input as { agent: string }).agent), ['claude', 'codex', 'gemini'])
  assert.equal(view.valueOf(agent), 'gemini')
  await clean(view)
})

test('says which of the two it is and whether the agent gets the task', async () => {
  const command = { ...preview(), target: { kind: 'command' as const, command: 'make task' } }
  for (const [shown, press, title, text] of [
    [preview(true), start('TASK-12'), 'Start this task?', 'Creates a worktree and gives the agent the task.'],
    [preview(), button('Worktree only'), 'Create a worktree only?', 'Creates a worktree and opens the agent without the task.'],
    [command, start('TASK-12'), 'Run the Start command?', 'Runs your Start command. The plugin gives the agent no prompt.']
  ] as const) {
    const view = await draw(ready(), { 'tasks.prepare': shown })
    await view.press(row('TASK-12'))
    await view.press(press)
    assert.ok(view.find({ type: 'Text', text: title }))
    assert.ok(view.find({ type: 'Text', text }))
    await view.press(button('Cancel'))
    assert.equal(view.find({ type: 'Text', text: title }), null)
    assert.deepEqual(inputs(view, 'tasks.confirm'), [])
    await clean(view)
  }
})

test('says afterwards what was done, and claims no unchanged status for Start', async () => {
  const command = { ...preview(), target: { kind: 'command' as const, command: 'make task' } }
  for (const [shown, press, confirm, title, text] of [
    [preview(true), start('TASK-12'), 'Create worktree', 'Worktree created', 'The agent was given the task.'],
    [preview(), button('Worktree only'), 'Create worktree', 'Worktree created', "The task's status was not changed."],
    [command, start('TASK-12'), 'Run command', 'Command started', 'It runs in a terminal of the main workspace.']
  ] as const) {
    const view = await draw(ready(), { 'tasks.prepare': shown, 'tasks.confirm': { created: true } })
    await view.press(row('TASK-12'))
    await view.press(press)
    await view.press(button(confirm))
    assert.equal(view.find({ type: 'Callout', label: title })!.text, `${title} ${text}`)
    await clean(view)
  }
})

test('shortens only what it shows of a call or command Orca would refuse', async () => {
  const command = `make ${'x'.repeat(2000)} end`
  const call = `terminal.create\n${'y'.repeat(20000)}`
  const view = await draw(ready(), { 'tasks.prepare': { ...preview(), target: { kind: 'command' as const, command }, call }, 'tasks.confirm': { created: true } })
  await view.press(start('TASK-12'))
  const items = view.find({ type: 'KeyValue' })!.props.items as { value: string }[]
  assert.ok(items[1]!.value.startsWith('make xxx') && items[1]!.value.length <= 1024)
  assert.ok(view.find({ type: 'Text', text: `Shortened here: the command is ${command.length} characters. Details shows the call.` }))
  await view.toggle({ type: 'Collapsible', label: 'Details' })
  const code = view.find({ type: 'Code' })!.text
  assert.ok(code.startsWith('terminal.create') && code.length <= 16384)
  assert.ok(view.find({ type: 'Text', text: `Shortened for display: the full call is ${call.length} characters. The call that is made is complete.` }))
  await view.press(button('Run command'))
  assert.deepEqual(inputs(view, 'tasks.confirm'), [{ token: 'preview-only' }])
  await clean(view)
})

const creatingLine = 'Creating the worktree…'
const slowCreate = async () => { await delay(200); return { created: true as const } }

test('shows a spinner right above the buttons while it creates, without moving them', async () => {
  const view = await draw(ready(), { 'tasks.prepare': preview(), 'tasks.confirm': slowCreate })
  await view.press(start('TASK-12'))
  const before = view.find(button('Create worktree'))!.path
  const pending = view.press(button('Create worktree'))
  await delay(30)
  assert.equal(view.findAll({ type: 'Spinner', label: creatingLine }).length, 1)
  assert.equal(view.find(button('Create worktree'))!.path, before)
  const drawn = JSON.stringify(view.tree())
  assert.ok(drawn.indexOf('"Spinner"') < drawn.indexOf('"Create worktree"'))
  assert.ok(drawn.indexOf('"Spinner"') > drawn.indexOf('"Collapsible","key"') && drawn.indexOf('"Spinner"') > drawn.indexOf('"Select"'))
  await pending
  await delay(100)
  await view.settled()
  assert.equal(view.find({ type: 'Spinner' }), null)
  await clean(view)
})

test('shows the progress only on the board that started it', async () => {
  const view = await draw(ready(), { 'tasks.prepare': preview(), 'tasks.confirm': async () => { await delay(800); return { created: true } } })
  await view.press(start('TASK-12'))
  // Past the request spacing, so the next board is asked for as soon as it is signalled.
  await delay(250)
  const pending = view.press(button('Create worktree'))
  await delay(30)
  const other = signal(view, ready({ root: '/demo/api' }))
  await delay(100)
  // The other board is on screen, and has a card with the same id.
  assert.equal(details(view, 'TASK-12'), null)
  assert.ok(card(view, 'TASK-12'))
  assert.equal(view.find({ type: 'Spinner' }), null)
  await Promise.all([pending, other])
  await clean(view)
})

test('says why a press does nothing while another task is being created', async () => {
  const waiting = 'Another task is still being set up. Press again when it has finished.'
  for (const [id, query] of [['TASK-16', start('TASK-16')], ['TASK-18', button('Worktree only')]] as const) {
    const view = await draw(ready(), { 'tasks.prepare': preview(), 'tasks.confirm': slowCreate })
    await view.press(start('TASK-12'))
    // Worktree only is in an open card, and opening it keeps the other card's creation going.
    const pending = view.press(button('Create worktree'))
    await delay(20)
    const opening = id === 'TASK-18' ? view.press(row(id)) : null
    await delay(20)
    const pressed = view.press(query)
    await delay(20)
    assert.equal(view.findAll({ type: 'Text', text: waiting }).length, 1, id)
    assert.ok(card(view, id)!.text.includes(waiting), id)
    await Promise.all([pending, opening, pressed])
    await delay(100)
    await view.settled()
    assert.equal(view.find({ type: 'Text', text: waiting }), null)
    assert.equal(inputs(view, 'tasks.prepare').length, 1)
    await clean(view)
  }
})

test('says nothing extra on the card that is being created, which shows its own progress', async () => {
  const view = await draw(ready(), { 'tasks.prepare': preview(), 'tasks.confirm': slowCreate })
  await view.press(start('TASK-12'))
  const pending = view.press(button('Create worktree'))
  await delay(20)
  const pressed = view.press(start('TASK-12'))
  await delay(20)
  assert.equal(view.find({ type: 'Text', text: /still being set up/ }), null)
  await Promise.all([pending, pressed])
  assert.equal(inputs(view, 'tasks.prepare').length, 1)
  await clean(view)
})

test('shows errors as callouts in the task they belong to', async () => {
  const view = await draw(ready(), {
    'tasks.prepare': () => { throw hostError('action_failed', 'Project main workspace is missing or ambiguous.') },
    'tasks.open': () => { throw hostError('action_failed', 'Task file is missing.') }
  })
  await view.press(row('TASK-12'))
  await view.press(start('TASK-12'))
  await view.press(button('Open'))
  assert.match(details(view, 'TASK-12')!.text, /main workspace is missing/)
  assert.match(details(view, 'TASK-12')!.text, /Task file is missing/)
  assert.equal(view.findAll({ type: 'Callout' }).length, 2)
  await clean(view)
})

test('keeps a confirmation through board updates and drops it with another board', async () => {
  const view = await draw(ready(), { 'tasks.prepare': preview() })
  await view.press(row('TASK-12'))
  await view.press(start('TASK-12'))
  await publish(view, ready({ tasks: [...board.tasks, task('TASK-31', 'New one')] }))
  assert.ok(view.find(button('Create worktree')))
  await publish(view, ready({ root: '/demo/api' }))
  assert.equal(view.find(button('Create worktree')), null)
  assert.equal(details(view, 'TASK-12'), null)
  await clean(view)
})

test('drops a preview that arrives after the board changed', async () => {
  const view = await draw(ready(), { 'tasks.prepare': async () => { await delay(100); return preview() } })
  await view.press(row('TASK-12'))
  const pressed = view.press(start('TASK-12'))
  await delay(20)
  const posted = publish(view, ready({ root: '/demo/api' }))
  await Promise.all([pressed, posted])
  await delay(150)
  await view.settled()
  await view.press(row('TASK-12'))
  assert.equal(view.find(button('Create worktree')), null)
  await clean(view)
})

test('disables Start and Worktree only without an agent', async () => {
  const view = await draw(ready({}, { agents: [] }))
  assert.equal(view.find(start('TASK-12'))!.disabled, true)
  await view.press(row('TASK-12'))
  assert.equal(view.find(start('TASK-12'))!.disabled, true)
  assert.equal(view.find(button('Worktree only'))!.disabled, true)
  assert.match(details(view, 'TASK-12')!.text, /No accepted agents/)
  await clean(view)
})

test('searches id, title and label without asking the worker', async () => {
  const view = await draw()
  for (const query of ['task-15', 'CSV', 'Reports']) {
    await view.type({ label: 'Search tasks' }, query, { replace: true })
    assert.deepEqual(rows(view), ['/TASK-15'])
  }
  await view.type({ label: 'Search tasks' }, 'nothing like this', { replace: true })
  assert.ok(view.find({ type: 'EmptyState', label: 'No matching tasks' }))
  assert.equal(view.host.callsOf('plugin.request').length, 1)
  await clean(view)
})

test('keeps filters closed, names the active ones and remembers them per board', async () => {
  const view = await draw()
  const filters = { type: 'Collapsible', label: 'Filters' }
  assert.equal(view.find(filters)!.props.description, 'None')
  assert.equal(view.find({ type: 'Select' }), null)
  await view.toggle(filters)
  await view.select({ type: 'Select', label: 'Milestone' }, 'v:m-0')
  await view.select({ type: 'Select', label: 'Priority' }, 'v:high')
  assert.equal(view.find(filters)!.props.description, 'Public beta, High')
  assert.deepEqual(rows(view), ['/TASK-12'])
  await publish(view, ready({ root: '/demo/api' }))
  assert.equal(view.find(filters)!.props.description, 'None')
  await publish(view, ready())
  assert.equal(view.find(filters)!.props.description, 'Public beta, High')
  await view.press(button('Clear all'))
  assert.equal(rows(view).length, 5)
  await clean(view)
})

// Waits past the spacing between requests and any retry, then for the panel to redraw.
async function rest(view: View, ms = 800) {
  await delay(ms)
  await view.settled()
}

const titled = (title: string) => ready({ tasks: [task('TASK-1', title)] })

test('retries a failed read once, keeping the board, the open task and the confirmation', async () => {
  let fail = 0
  const view = await draw(ready(), {
    'tasks.get': () => {
      if (fail-- > 0) throw hostError('timeout', 'The worker did not answer.')
      return served
    },
    'tasks.prepare': preview()
  })
  await view.press(row('TASK-12'))
  await view.press(start('TASK-12'))
  fail = 1
  await publish(view, ready({ tasks: [...board.tasks, task('TASK-31', 'New one')] }))
  await rest(view)
  assert.ok(view.find(button('Create worktree')))
  assert.ok(view.find(row('TASK-31')))
  await clean(view)
})

test('retries a failed first read once', async () => {
  let calls = 0
  const view = await draw(ready(), {
    'tasks.get': () => {
      if (++calls === 1) throw hostError('timeout', 'The worker did not answer.')
      return served
    }
  })
  await rest(view)
  assert.equal(calls, 2)
  assert.ok(view.find(row('TASK-12')))
  await clean(view)
})

test('shows the error when the retry fails too, as for a board that is too large', async () => {
  let calls = 0
  let fail = false
  const view = await draw(ready(), {
    'tasks.get': () => {
      calls++
      if (fail) throw hostError('invalid_params', 'The answer is too large.')
      return served
    }
  })
  fail = true
  await view.post('tasks.changed', null)
  await rest(view, 1200)
  assert.equal(calls, 3)
  assert.match(view.find({ type: 'EmptyState' })!.text, /too large/)
  await clean(view)
})

test('asks for one board at a time, spaced, and ends on the latest', async () => {
  const starts: number[] = []
  let running = 0
  let most = 0
  const view = await draw(ready(), {
    'tasks.get': async () => {
      starts.push(Date.now())
      most = Math.max(most, ++running)
      const value = served
      await delay(50)
      running--
      return value
    }
  })
  await rest(view)
  const posted: Promise<unknown>[] = []
  for (let edit = 1; edit <= 20; edit++) {
    posted.push(signal(view, titled(`Signal ${edit}`)))
    await delay(10)
  }
  await Promise.all(posted)
  await rest(view)
  assert.equal(most, 1)
  // Orca allows 120 requests in 10 seconds, and the presses need some of them.
  for (let index = 1; index < starts.length; index++) assert.ok(starts[index]! - starts[index - 1]! >= 190, `requests ${starts[index]! - starts[index - 1]!} ms apart`)
  assert.match(view.find(row('TASK-1'))!.text, /Signal 20/)
  await clean(view)
})

test('shows a single edit in under a second', async () => {
  const view = await draw()
  const began = Date.now()
  await signal(view, titled('Edited'))
  while (!view.find({ type: 'ListItem', text: /Edited/ })) {
    assert.ok(Date.now() - began < 1000, 'not drawn within a second')
    await delay(10)
    await view.settled()
  }
  await clean(view)
})

test('keeps the action being prepared when the agent changes meanwhile', async () => {
  const view = await draw(ready(), { 'tasks.prepare': async () => { await delay(100); return preview() } })
  await view.press(start('TASK-12'))
  const first = view.press(button('Worktree only'))
  await delay(30)
  await Promise.all([first, view.select({ type: 'Select', label: 'Agent' }, 'codex')])
  await delay(400)
  await view.settled()
  assert.deepEqual(inputs(view, 'tasks.prepare').at(-1), { project: null, id: 'TASK-12', agent: 'codex', action: 'worktree' })
  await clean(view)
})

test('keeps the confirmation and the agent as they are while it creates', async () => {
  const view = await draw(ready(), { 'tasks.prepare': preview(), 'tasks.confirm': async () => { await delay(200); return { created: true } } })
  await view.press(start('TASK-12'))
  const creating = view.press(button('Create worktree'))
  await delay(30)
  const others = [view.press(button('Cancel')), view.select({ type: 'Select', label: 'Agent' }, 'codex')]
  await delay(30)
  assert.ok(view.find(button('Create worktree')))
  await Promise.all([creating, ...others])
  await delay(300)
  await view.settled()
  assert.equal(view.persisted.plugin.agent ?? '', '')
  await view.press(start('TASK-15'))
  assert.deepEqual(inputs(view, 'tasks.prepare').map(input => (input as { agent: string }).agent), ['claude', 'claude'])
  await clean(view)
})

// `plugin check` only reports what it could draw, so a card that stayed closed would pass it.
const inOpenCard: Record<keyof typeof openCards, RegExp> = {
  openTask: /Public beta/, otherBranch: /only on another branch/, confirmStart: /gives the agent the task/,
  confirmWorktreeOnly: /without the task/, confirmCommand: /Run the Start command\?/, longCommand: /Shortened here/,
  existingWorktree: /already has a worktree named task-12.*Go to worktree/, creating: /Create worktree/, waiting: /still being set up/,
  created: /The agent was given the task.*Go to agent/, createdWithoutTerminal: /Go to worktree/, failed: /already exists/
}

test('every check scenario for an open task draws its open card', async () => {
  assert.deepEqual(Object.keys(openCards).sort(), Object.keys(inOpenCard).sort())
  for (const [name, content] of Object.entries(inOpenCard)) {
    const scenario = scenarios[name as keyof typeof openCards]
    assert.equal(scenario, openCards[name as keyof typeof openCards])
    const view = await mount(panel, { host: mockHost({ requests: scenario.requests }) })
    const open = view.findAll({ type: 'Box' }).filter(item => item.key?.endsWith(':open'))
    assert.equal(open.length, 1, `${name} draws no open card`)
    const card = view.find({ type: 'Box', testId: open[0]!.key!.replace(/:open$/, ':card') })!
    assert.match(card.text, content, name)
    await clean(view)
  }
})

test('says in the card that it is creating or running, until that ends', async () => {
  const command = { ...preview(), target: { kind: 'command' as const, command: 'make task' } }
  for (const [shown, confirm, line] of [[preview(), 'Create worktree', 'Creating the worktree…'], [command, 'Run command', 'Running the command…']] as const) {
    const view = await draw(ready(), { 'tasks.prepare': shown, 'tasks.confirm': async () => { await delay(150); return { created: true } } })
    await view.press(start('TASK-12'))
    const before = view.find(start('TASK-12'))!
    const pending = view.press(button(confirm))
    await delay(30)
    assert.equal(view.findAll({ type: 'Spinner', label: line }).length, 1)
    assert.equal(view.find(button(confirm))!.disabled, false)
    assert.equal(view.find(start('TASK-12'))!.path, before.path)
    // Closing the card must not hide that something is still running.
    const closing = view.press(row('TASK-12'))
    await delay(30)
    assert.equal(details(view, 'TASK-12'), null)
    const spinners = view.findAll({ type: 'Spinner', label: line })
    assert.equal(spinners.length, 1, 'gone from the closed card')
    assert.ok(spinners[0]!.path.startsWith(card(view, 'TASK-12')!.path))
    await Promise.all([pending, closing])
    await delay(200)
    await view.settled()
    assert.equal(view.find({ type: 'Spinner' }), null)
    await clean(view)
  }
})

test('warns in the confirmation that the project already has a worktree for the task', async () => {
  const view = await draw(ready(), { 'tasks.prepare': { ...preview(), existing: 'task-12' } })
  await view.press(start('TASK-12'))
  assert.ok(view.find({ type: 'Callout', text: /This project already has a worktree named task-12\. This creates another\./ }))
  assert.equal(view.find(button('Create worktree'))!.disabled, false)
  await clean(view)
})

test('draws 200 of 1000 tasks, counts them all and searches them all', async () => {
  const many = (status: string, from: number, count: number) => Array.from({ length: count }, (_, index) => task(`TASK-${from + index}`, `Made-up task ${from + index}`, { status }))
  const view = await draw(ready({ tasks: [...many('In Progress', 1000, 400), ...many('To Do', 1, 150), ...many('In Review', 2000, 450)] }))
  assert.equal(rows(view).length, 200)
  // In section order: all of To Do, then the start of In Progress.
  assert.deepEqual([rows(view)[0], rows(view)[149], rows(view)[150], rows(view)[199]], ['/TASK-1', '/TASK-150', '/TASK-1000', '/TASK-1049'])
  assert.deepEqual(view.findAll({ type: 'Collapsible' }).filter(item => item.label !== 'Filters').map(item => [item.label, item.props.description]), [['To Do', '150'], ['In Progress', '400'], ['In Review', '450']])
  assert.ok(view.find({ type: 'Text', text: 'Showing 200 of 1000 tasks. Search or filter to see the others.' }))
  await view.type({ label: 'Search tasks' }, 'TASK-2449', { replace: true })
  assert.deepEqual(rows(view), ['/TASK-2449'])
  assert.equal(view.find({ type: 'Text', text: /Showing/ }), null)
  await clean(view)
})

test('says when there are no tasks to show', async () => {
  const view = await draw(ready({ tasks: [] }))
  assert.ok(view.find({ type: 'EmptyState', label: 'No tasks to show' }))
  await clean(view)
})

for (const [name, snapshot] of Object.entries(problems)) {
  test(`explains the ${name} state`, async () => {
    const view = await draw(snapshot)
    const state = view.find({ type: 'EmptyState' })!
    if (snapshot.state !== 'loading' && snapshot.state !== 'ready') assert.ok(state.text.includes(snapshot.message))
    assert.equal(view.findAll({ type: 'ListItem' }).length, 0)
    await clean(view)
  })
}

const inside = (view: View, callout: object, text: string) => {
  const box = view.find({ type: 'Callout', ...callout })!
  return view.findAll(button(text)).filter(item => item.path.startsWith(box.path))
}
const done = { label: 'Worktree created' }
const warning = { text: /already has a worktree named task-12\. This creates another\./ }
const existing = { ...preview(true), existing: 'task-12', canOpenExisting: true as const }
const failures = (view: View) => view.findAll({ type: 'Callout' }).filter(item => item.props.tone === 'danger').map(item => item.text)

async function created(go: 'agent' | 'worktree' | undefined, requests: MockRequests = {}) {
  const view = await draw(ready(), { 'tasks.prepare': preview(true), 'tasks.confirm': { created: true, ...(go ? { go } : {}) }, 'tasks.go': { went: true }, ...requests })
  await view.press(start('TASK-12'))
  await view.press(button('Create worktree'))
  return view
}

test('offers to go to the agent or the worktree it created, inside the message', async () => {
  for (const [go, text] of [['agent', 'Go to agent'], ['worktree', 'Go to worktree']] as const) {
    const view = await created(go)
    const [offered, ...more] = inside(view, done, text)
    assert.deepEqual([more.length, offered!.props.size, offered!.props.variant, offered!.disabled], [0, 'sm', 'outline', false])
    // Nothing switches by itself.
    assert.deepEqual(inputs(view, 'tasks.go'), [])
    await view.press(button(text))
    await view.press(button(text))
    assert.deepEqual(inputs(view, 'tasks.go'), [{ token: 'preview-only' }, { token: 'preview-only' }])
    assert.deepEqual(failures(view), [])
    await clean(view)
  }
})

test('offers no button when the worker offers nowhere to go', async () => {
  const view = await created(undefined)
  assert.equal(view.findAll({ type: 'Button', text: /^Go to/ }).length, 0)
  await clean(view)
})

test('says in the card why it could not go, and keeps the button', async () => {
  for (const [go, text, what] of [['agent', 'Go to agent', 'agent'], ['worktree', 'Go to worktree', 'worktree']] as const) {
    let fails = true
    const view = await created(go, { 'tasks.go': () => { if (fails) throw hostError('action_failed', 'The worktree may have been removed.'); return { went: true as const } } })
    await view.press(button(text))
    assert.deepEqual(failures(view), [`Could not go to the ${what} The worktree may have been removed.`])
    assert.equal(inside(view, done, text).length, 1)
    fails = false
    await view.press(button(text))
    assert.deepEqual(failures(view), [])
    await clean(view)
  }
})

test('goes to the existing worktree from the warning, closing the confirmation and creating nothing', async () => {
  const view = await draw(ready(), { 'tasks.prepare': existing, 'tasks.go': { went: true } })
  await view.press(start('TASK-12'))
  assert.equal(inside(view, warning, 'Go to worktree').length, 1)
  await view.press(button('Go to worktree'))
  assert.deepEqual(inputs(view, 'tasks.go'), [{ token: 'preview-only' }])
  assert.deepEqual(inputs(view, 'tasks.confirm'), [])
  assert.equal(view.find(button('Create worktree')), null)
  assert.ok(details(view, 'TASK-12'))
  assert.deepEqual(failures(view), [])
  await clean(view)
})

test('says in the card why it could not go to the existing worktree', async () => {
  const view = await draw(ready(), { 'tasks.prepare': existing, 'tasks.go': () => { throw hostError('action_failed', 'Gone.') } })
  await view.press(start('TASK-12'))
  await view.press(button('Go to worktree'))
  assert.deepEqual(failures(view), ['Could not go to the worktree Gone.'])
  await clean(view)
})

test('warns without a button when the worktree cannot be opened', async () => {
  const view = await draw(ready(), { 'tasks.prepare': { ...preview(true), existing: 'task-12' } })
  await view.press(start('TASK-12'))
  assert.ok(view.find({ type: 'Callout', ...warning }))
  assert.equal(view.find(button('Go to worktree')), null)
  await clean(view)
})

test('does not leave a confirmation that is being created', async () => {
  const view = await draw(ready(), { 'tasks.prepare': existing, 'tasks.confirm': async () => { await delay(200); return { created: true } } })
  await view.press(start('TASK-12'))
  const creating = view.press(button('Create worktree'))
  await delay(30)
  await Promise.all([creating, view.press(button('Go to worktree'))])
  await delay(300)
  await view.settled()
  assert.deepEqual(inputs(view, 'tasks.go'), [])
  assert.ok(view.find({ type: 'Callout', ...done }))
  await clean(view)
})

// Going there moves the focus, so another board arrives while the request is still open.
test('shows no error and stays usable when the board changes during the request', async () => {
  for (const fails of [false, true]) {
    const view = await created('agent', { 'tasks.go': async () => {
      await delay(500)
      if (fails) throw hostError('action_failed', 'Too late.')
      return { went: true }
    } })
    const going = view.press(button('Go to agent'))
    await delay(30)
    await publish(view, ready({ root: '/demo/web-app-task-12' }))
    await going
    await delay(500)
    await view.settled()
    await view.press(row('TASK-12'))
    assert.deepEqual(failures(view), [])
    assert.equal(view.find(button('Go to agent')), null)
    await view.press(start('TASK-12'))
    assert.ok(view.find(button('Create worktree')))
    await clean(view)
  }
})

test('says what to run for a 1.x board and for an old CLI, with nothing to press', async () => {
  const view = await draw(problems.oldBoard)
  const drawn = () => JSON.stringify(view.tree())
  for (const part of [/This board needs an upgrade/, /1\.x format/, /Commit your work, then run this/, /backlog task list --plain/, /Review the changes and commit them\./]) assert.match(drawn(), part)
  assert.equal(view.findAll({ type: 'Button' }).length, 0)
  await publish(view, problems.oldVersion)
  for (const part of [/Backlog\.md 2\.1 or newer is needed/, /Update it:/, /npm install -g backlog\.md/, /backlogPath/]) assert.match(drawn(), part)
  assert.ok(!drawn().includes('task list --plain'))
  assert.equal(view.findAll({ type: 'Button' }).length, 0)
  await clean(view)
})

const picker = (view: View) => view.find({ type: 'Select', label: 'Project' })
const choices = (view: View) => (picker(view)!.props.options as { label: string }[]).map(option => option.label)
const choose = (view: View, value: string) => view.select({ type: 'Select', label: 'Project' }, value)
const shopRow = (key: string) => ({ type: 'ListItem', testId: key })
const shopStart = (key: string) => ({ type: 'Button', testId: `${key}:start` })

test('offers the projects of a workspace above Search, with their open tasks', async () => {
  const view = await draw(workspace())
  assert.equal(picker(view)!.props.labelHidden, true)
  assert.equal(picker(view)!.props.value, 'all')
  assert.deepEqual(choices(view), ['All projects (7)', 'flower-shop (3)', 'book-shop (2)', 'bike-repair (2)'])
  await publish(view, workspace({ showDone: true, tasks: workspaceTasks.filter(item => item.project !== 'bike-repair') }))
  assert.deepEqual(choices(view), ['All projects (6)', 'flower-shop (3)', 'book-shop (3)', 'bike-repair (0)'])
  await publish(view, ready())
  assert.equal(picker(view), null)
  await clean(view)
})

test('names the project on each card with All projects, and not with one', async () => {
  const view = await draw(workspace())
  assert.equal(view.find(shopRow('flower-shop/TASK-1'))!.text, 'Add a spring bouquet page flower-shop · TASK-1 · high · shop')
  assert.equal(view.find({ type: 'Text', text: 'flower-shop' })!.props.muted, undefined)
  await choose(view, 'p:book-shop')
  assert.deepEqual(rows(view), ['book-shop/TASK-1', 'book-shop/TASK-2'])
  assert.equal(view.find(shopRow('book-shop/TASK-1'))!.text, 'List signed copies on their own shelf TASK-1 · high')
  await clean(view)
})

test('closes the open card when the focus changes, though the workspace stays', async () => {
  const view = await draw(workspace())
  const isOpen = () => view.find(shopRow('flower-shop/TASK-1'))!.props.current
  await view.press(shopRow('flower-shop/TASK-1'))
  await publish(view, workspace())
  assert.equal(isOpen(), true)
  await publish(view, workspace({ seq: 2 }))
  assert.equal(isOpen(), false)
  await clean(view)
})

test('follows the project of the focus, and keeps a choice until the focus changes', async () => {
  const view = await draw(workspace({ chosen: 'flower-shop' }))
  assert.equal(picker(view)!.props.value, 'p:flower-shop')
  await choose(view, 'all')
  await publish(view, workspace({ chosen: 'flower-shop' }))
  assert.equal(picker(view)!.props.value, 'all')
  await publish(view, workspace({ chosen: 'book-shop', seq: 2 }))
  assert.equal(picker(view)!.props.value, 'p:book-shop')
  assert.equal(view.host.callsOf('storage.set').length, 0)
  await clean(view)
})

test('keeps two TASK-1 apart', async () => {
  const view = await draw(workspace(), { 'tasks.prepare': preview() })
  await view.press(shopRow('book-shop/TASK-1'))
  assert.equal(view.findAll({ type: 'Box' }).filter(item => item.key?.endsWith(':open')).length, 1)
  assert.equal(view.find(shopRow('flower-shop/TASK-1'))!.props.current, false)
  await view.press(shopStart('flower-shop/TASK-1'))
  assert.deepEqual(inputs(view, 'tasks.prepare'), [{ project: 'flower-shop', id: 'TASK-1', agent: 'claude', action: 'start' }])
  assert.equal(view.findAll({ type: 'Text', text: 'Start this task?' }).length, 1)
  assert.ok(view.find({ type: 'Box', testId: 'flower-shop/TASK-1:open' }))
  await clean(view)
})

test('turns Start and Worktree only off for a project without one Orca repository, and says why', async () => {
  const [flowers, books, bikes] = workspaceProjects
  const view = await draw(workspace({ projects: [flowers!, { ...books!, orca: { ambiguous: 'Book-Shop' } }, { ...bikes!, orca: 'missing' }] }))
  assert.match(view.find(shopRow('bike-repair/TASK-1'))!.text, /· not in Orca$/)
  assert.ok(!view.find(shopRow('book-shop/TASK-1'))!.text.includes('not in Orca'))
  for (const [key, message] of [
    ['bike-repair/TASK-1', /Add bike-repair to Orca.*no repository for this project, so there is nowhere to create a worktree\./],
    ['book-shop/TASK-1', /More than one Orca repository is named Book-Shop/]
  ] as const) {
    assert.equal(view.find(shopStart(key))!.disabled, true)
    await view.press(shopRow(key))
    assert.equal(view.find(shopStart(key))!.props.variant, 'outline')
    assert.ok(view.find({ type: 'Callout', text: message }))
    assert.equal(view.find(button('Worktree only'))!.disabled, true)
    assert.equal(view.find(button('Open'))!.disabled, false)
  }
  await clean(view)
})

test('warns about a project that cannot be read, marks it in the choice and keeps the others', async () => {
  const view = await draw(scenarios.workspaceUnreadable.requests['tasks.get'] as Snapshot)
  const warning = { type: 'Callout', text: /Could not read bike-repair.*Its folder is missing\. The other projects are shown\./ }
  assert.ok(view.find(warning))
  assert.equal(choices(view).at(-1), 'bike-repair (cannot be read)')
  assert.equal(rows(view).length, 5)
  await choose(view, 'p:flower-shop')
  assert.equal(view.find(warning), null)
  await choose(view, 'p:bike-repair')
  assert.ok(view.find(warning))
  assert.equal(view.find({ type: 'EmptyState' }), null)
  await clean(view)
})

test('says that a chosen project has nothing to do', async () => {
  const view = await draw(scenarios.workspaceEmpty.requests['tasks.get'] as Snapshot)
  const empty = view.find({ type: 'EmptyState' })!
  assert.equal(empty.props.title, 'No tasks to show')
  assert.equal(empty.props.description, 'This project has no open tasks.')
  await clean(view)
})

test('names the project of a milestone with All projects only', async () => {
  const view = await draw(workspace())
  const milestones = () => (view.find({ type: 'Select', label: 'Milestone' })!.props.options as { label: string }[]).map(option => option.label)
  await view.toggle({ type: 'Collapsible', label: 'Filters' })
  assert.deepEqual(milestones(), ['All', 'bike-repair: Online booking', 'flower-shop: Spring opening', 'None'])
  await choose(view, 'p:flower-shop')
  assert.deepEqual(milestones(), ['All', 'Spring opening', 'None'])
  await clean(view)
})

test('draws every workspace scenario', async () => {
  for (const [name, scenario] of Object.entries(workspaces)) {
    assert.equal(scenarios[name as keyof typeof workspaces], scenario)
    const view = await mount(panel, { host: mockHost({ requests: scenario.requests }) })
    assert.ok(view.find({ type: 'Select', label: 'Project' }), name)
    await clean(view)
  }
})

test('says when two projects reach one Orca repository', async () => {
  const [flowers, books, bikes] = workspaceProjects
  const view = await draw(workspace({ projects: [flowers!, { ...books!, orca: { shared: 'web' } }, bikes!] }))
  assert.equal(view.find(shopStart('book-shop/TASK-1'))!.disabled, true)
  await view.press(shopRow('book-shop/TASK-1'))
  assert.ok(view.find({ type: 'Callout', text: /Two projects match the Orca repository web\./ }))
  await clean(view)
})

test('says to upgrade a workspace in the workspace folder', async () => {
  const view = await draw(problems.oldWorkspace!)
  const help = view.find({ type: 'Markdown' })!.props.content as string
  assert.match(help, /run this in the workspace folder/)
  assert.ok(!help.includes('in the repository'))
  await clean(view)
})
