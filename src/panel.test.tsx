import { assert, hostError, mockHost, mount, test, type MockRequests } from 'orca/testing'
import { setTimeout as delay } from 'node:timers/promises'
import * as panel from './panel.tsx'
import { board, preview, problems, ready, task } from './panel-data.ts'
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
  assert.match(details(view, 'TASK-12')!.text, /^Public beta · 0\/3 checks Start Dispatch Open$/)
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
  assert.match(details(view, 'TASK-15')!.text, /Start in a new worktree\?/)
  assert.equal(view.findAll(start('TASK-15')).length, 1)
  assert.deepEqual(inputs(view, 'tasks.prepare'), [{ project: null, id: 'TASK-15', agent: 'claude', action: 'start' }])
  assert.deepEqual(inputs(view, 'tasks.confirm'), [])
  await clean(view)
})

test('explains why a task from another branch cannot be opened, started or dispatched', async () => {
  const view = await draw()
  await view.press(row('TASK-21'))
  assert.ok(view.find({ type: 'Callout', text: /only on another branch.*open, start or dispatch/ }))
  for (const query of [start('TASK-21'), button('Dispatch'), button('Open')]) assert.equal(view.find(query)!.disabled, true)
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
  assert.match(open.text, /Start in a new worktree\?/)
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

test('keeps the confirmation on screen while it prepares or creates, so focus stays put', async () => {
  let calls = 0
  const view = await draw(ready(), {
    'tasks.prepare': async () => { if (calls++) await delay(100); return preview() },
    'tasks.confirm': async () => { await delay(100); return { created: true } }
  })
  await view.press(row('TASK-12'))
  await view.press(start('TASK-12'))
  for (const act of [() => view.select({ type: 'Select', label: 'Agent' }, 'codex'), () => view.press(button('Create worktree'))]) {
    const pending = act()
    await delay(30)
    assert.equal(view.find(button('Create worktree'))!.disabled, true)
    assert.equal(view.find(button('Cancel'))!.disabled, true)
    await pending
    await delay(150)
    await view.settled()
  }
  assert.ok(view.find({ type: 'Callout', label: 'Worktree created' }))
  await clean(view)
})

test('cancel creates nothing, and dispatch asks its own question', async () => {
  const view = await draw(ready(), { 'tasks.prepare': preview(true) })
  await view.press(row('TASK-12'))
  await view.press(button('Dispatch'))
  assert.match(details(view, 'TASK-12')!.text, /Dispatch an agent on this task\?/)
  await view.press(button('Cancel'))
  assert.equal(view.find(button('Create worktree')), null)
  assert.deepEqual(inputs(view, 'tasks.confirm'), [])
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

test('disables dispatch under a start command, and start without an agent', async () => {
  const blocked = await draw(ready({}, { dispatchBlocked: true }))
  await blocked.press(row('TASK-12'))
  assert.equal(blocked.find(button('Dispatch'))!.disabled, true)
  assert.equal(blocked.find(start('TASK-12'))!.disabled, false)
  assert.match(details(blocked, 'TASK-12')!.text, /Dispatch needs an empty Start command/)
  await clean(blocked)
  const none = await draw(ready({}, { agents: [] }))
  assert.equal(none.find(start('TASK-12'))!.disabled, true)
  await none.press(row('TASK-12'))
  assert.equal(none.find(start('TASK-12'))!.disabled, true)
  assert.match(details(none, 'TASK-12')!.text, /No accepted agents/)
  await clean(none)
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
