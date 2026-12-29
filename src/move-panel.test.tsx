import { assert, mockHost, mount, test, type MockRequests } from 'orca/testing'
import { setTimeout as delay } from 'node:timers/promises'
import * as panel from './panel.tsx'
import { moving } from './panel.check.ts'
import { board, ready, workspace, workspaceProjects } from './panel-data.ts'
import type { Move, Snapshot } from './protocol.ts'

type View = Awaited<ReturnType<typeof mount>>

/** A stand-in worker that moves tasks on its own board, except the ids in `refuse`. */
function draw(first: Snapshot = ready(), { refuse = {}, slow = 0 }: { refuse?: Record<string, string>; slow?: number } = {}) {
  const state = { served: first, refuse }
  const requests: MockRequests = {
    'tasks.get': () => state.served,
    'tasks.move': async (input: unknown) => {
      const move = input as Move
      if (slow) await delay(slow)
      const why = state.refuse[move.id]
      if (why) throw new Error(why)
      if (state.served.state === 'ready') {
        const { board } = state.served
        state.served = { ...state.served, board: { ...board, tasks: board.tasks.map(task => task.id === move.id && task.project === move.project ? { ...task, status: move.status } : task) } }
      }
      return { moved: true as const }
    }
  }
  return mount(panel, { host: mockHost({ requests }) }).then(view => ({ view, state }))
}

async function publish(view: View) {
  await view.post('tasks.changed', null)
  await delay(250)
  await view.settled()
}
async function clean(view: View) {
  assert.deepEqual([view.errors, view.warnings, view.refusals], [[], [], []])
  await view.unmount()
}

const button = (text: string) => ({ type: 'Button', text })
const pick = (key: string) => ({ type: 'Checkbox', testId: `${key}:pick` })
const target = { type: 'Select', label: 'Move selected tasks to' }
const moves = (view: View) => view.host.callsOf('plugin.request').filter(call => (call as { name: string }).name === 'tasks.move')
  .map(call => { const { project, id, status } = (call as { input: Move }).input; return [project, id, status] })
const options = (view: View) => (view.find(target)!.props.options as { value: string; disabled?: boolean }[]).map(item => item.disabled ? `(${item.value})` : item.value)

test('Select turns the cards into checkboxes, and Cancel turns them back, moving nothing', async () => {
  const { view } = await draw()
  assert.equal(view.find({ type: 'Checkbox', testId: '/TASK-12:pick' }), null)
  await view.press(button('Select'))
  assert.equal(view.find(button('Start')), null)
  assert.equal(view.find(pick('/TASK-12'))!.props.label, 'Add login rate limit')
  assert.equal(view.find(pick('/TASK-12'))!.props.description, 'TASK-12 · high · security')
  // No file here, so there is nothing to change.
  assert.equal(view.find(pick('/TASK-21'))!.disabled, true)
  assert.equal(view.find(target)!.disabled, true)
  await view.toggle(pick('/TASK-12'))
  assert.ok(view.find({ type: 'Text', text: '1 selected' }))
  await view.press(button('Cancel'))
  assert.ok(view.find(button('Start')))
  await view.press(button('Select'))
  assert.equal(view.valueOf(pick('/TASK-12')), false)
  assert.deepEqual(moves(view), [])
  await clean(view)
})

test('moves every ticked task that is not there yet, then Undo puts each back where it was', async () => {
  const { view } = await draw()
  await view.press(button('Select'))
  for (const id of ['TASK-12', 'TASK-15', 'TASK-18']) await view.toggle(pick(`/${id}`))
  assert.deepEqual(options(view), ['To Do', 'In Progress', 'In Review', 'Done'])
  await view.select(target, 'In Progress')
  assert.deepEqual(moves(view), [[null, 'TASK-12', 'In Progress'], [null, 'TASK-15', 'In Progress']])
  assert.ok(view.find({ type: 'Text', text: '2 tasks moved to In Progress' }))
  // Done with selecting.
  assert.equal(view.find(target), null)
  // Before the board on screen has caught up with the move.
  await view.press(button('Undo'))
  assert.deepEqual(moves(view).slice(2), [[null, 'TASK-12', 'To Do'], [null, 'TASK-15', 'To Do']])
  assert.ok(view.find({ type: 'Text', text: '2 tasks moved back' }))
  assert.equal(view.find(button('Undo')), null)
  await view.press({ type: 'IconButton', label: 'Dismiss' })
  assert.equal(view.find({ type: 'Text', text: '2 tasks moved back' }), null)
  await clean(view)
})

test('a status where every ticked task already is cannot be chosen', async () => {
  const { view } = await draw()
  await view.press(button('Select'))
  await view.toggle(pick('/TASK-12'))
  assert.deepEqual(options(view), ['(To Do)', 'In Progress', 'In Review', 'Done'])
  await clean(view)
})

test('moves what it can, and keeps the others ticked with the reason', async () => {
  const { view, state } = await draw(ready(), { refuse: { 'TASK-12': 'It still has open checks. Finish them first.' } })
  await view.press(button('Select'))
  for (const id of ['TASK-12', 'TASK-15']) await view.toggle(pick(`/${id}`))
  await view.select(target, 'Done')
  await publish(view)
  assert.ok(view.find({ type: 'Text', text: 'TASK-15 moved to Done' }))
  const failed = view.find({ type: 'Callout', label: 'Could not move 1 task' })!
  assert.match(failed.text, /TASK-12: It still has open checks\. Finish them first\./)
  assert.equal(view.valueOf(pick('/TASK-12')), true)
  assert.ok(view.find({ type: 'Text', text: '1 selected' }))
  // Trying again moves only that one, and Undo is then about that one.
  state.refuse = {}
  await view.select(target, 'Done')
  assert.deepEqual(moves(view), [[null, 'TASK-12', 'Done'], [null, 'TASK-15', 'Done'], [null, 'TASK-12', 'Done']])
  assert.equal(view.find({ type: 'Callout', label: 'Could not move 1 task' }), null)
  assert.ok(view.find({ type: 'Text', text: 'TASK-12 moved to Done' }))
  await clean(view)
})

test('Undo leaves alone a task that somebody moved on meanwhile', async () => {
  const { view, state } = await draw()
  await view.press(button('Select'))
  for (const id of ['TASK-12', 'TASK-15']) await view.toggle(pick(`/${id}`))
  await view.select(target, 'In Progress')
  state.served = ready({ tasks: board.tasks.map(task => task.id === 'TASK-12' ? { ...task, status: 'In Review' } : task.id === 'TASK-15' ? { ...task, status: 'In Progress' } : task) })
  await publish(view)
  await view.press(button('Undo'))
  assert.deepEqual(moves(view).slice(2), [[null, 'TASK-15', 'To Do']])
  assert.match(view.find({ type: 'Callout', label: 'Could not move 1 task' })!.text, /TASK-12: It is in In Review now, so it was left there\./)
  await clean(view)
})

test('says how far it is, and ignores presses meanwhile', async () => {
  const { view } = await draw(ready(), { slow: 100 })
  await view.press(button('Select'))
  for (const id of ['TASK-12', 'TASK-15', 'TASK-16']) await view.toggle(pick(`/${id}`))
  const first = view.select(target, 'Done')
  await delay(50)
  assert.ok(view.find({ type: 'Spinner', label: 'Moving 1 of 3…' }))
  await Promise.all([first, view.select(target, 'In Progress'), view.press(button('Cancel')), view.toggle(pick('/TASK-18'))])
  await delay(500)
  await view.settled()
  assert.deepEqual(moves(view).map(move => move[2]), ['Done', 'Done', 'Done'])
  assert.ok(view.find({ type: 'Text', text: '3 tasks moved to Done' }))
  await clean(view)
})

test('counts ticked tasks that a search hides, and still moves them', async () => {
  const { view } = await draw()
  await view.press(button('Select'))
  await view.toggle(pick('/TASK-12'))
  await view.type({ type: 'Input', label: 'Search tasks' }, 'reports')
  await view.toggle(pick('/TASK-15'))
  assert.ok(view.find({ type: 'Text', text: '2 selected, 1 of them not shown' }))
  await view.select(target, 'In Review')
  assert.equal(moves(view).length, 2)
  await clean(view)
})

test('stops when another board arrives, says nothing there, and offers Undo back on its own board', async () => {
  const { view, state } = await draw(ready(), { slow: 150 })
  await view.press(button('Select'))
  for (const id of ['TASK-12', 'TASK-15', 'TASK-16']) await view.toggle(pick(`/${id}`))
  const moving = view.select(target, 'Done')
  await delay(20)
  state.served = ready({ root: '/demo/other' })
  await view.post('tasks.changed', null)
  await moving
  await delay(600)
  await view.settled()
  const sent = moves(view).length
  assert.ok(sent < 3)
  assert.equal(view.find(target), null)
  assert.equal(view.find(button('Undo')), null)
  assert.ok(view.find(button('Start')))
  state.served = ready()
  await publish(view)
  assert.ok(view.find({ type: 'Text', text: `${sent} of 3 tasks moved to Done before this was interrupted` }))
  await view.press(button('Undo'))
  assert.equal(moves(view).length, sent * 2)
  await clean(view)
})

test('stops when the focus moves inside a workspace, and leaves nothing ticked', async () => {
  const { view, state } = await draw(workspace(), { slow: 150 })
  await view.press(button('Select'))
  for (const id of [1, 2, 3]) await view.toggle(pick(`flower-shop/TASK-${id}`))
  const moving = view.select(target, 'Done')
  await delay(20)
  // Another project cannot be chosen meanwhile.
  const choosing = view.select({ type: 'Select', label: 'Project' }, 'p:book-shop')
  await delay(20)
  assert.equal(view.valueOf({ type: 'Select', label: 'Project' }), 'all')
  state.served = workspace({ seq: 2, chosen: 'book-shop' })
  await view.post('tasks.changed', null)
  await Promise.all([moving, choosing])
  await delay(600)
  await view.settled()
  const sent = moves(view).length
  assert.ok(sent < 3)
  assert.equal(view.find(target), null)
  assert.ok(view.find({ type: 'Text', text: `${sent} of 3 tasks moved to Done before this was interrupted` }))
  await clean(view)
})

test('keeps the reason of a task that was refused before the interruption, and can dismiss it', async () => {
  const { view, state } = await draw(ready(), { slow: 100, refuse: { 'TASK-12': 'It still has open checks. Finish them first.' } })
  await view.press(button('Select'))
  for (const id of ['TASK-12', 'TASK-15', 'TASK-16']) await view.toggle(pick(`/${id}`))
  const moving = view.select(target, 'Done')
  await delay(130)
  // The change of board also refuses the one under way. That says nothing about the task.
  state.refuse['TASK-15'] = 'That task is not on the board shown now.'
  state.served = ready({ root: '/demo/other' })
  await view.post('tasks.changed', null)
  await moving
  await delay(600)
  state.served = ready()
  await publish(view)
  assert.equal(view.find({ type: 'Callout', label: 'Could not move 1 task' })!.text.includes('TASK-12: It still has open checks.'), true)
  await view.press({ type: 'IconButton', label: 'Dismiss' })
  assert.equal(view.find({ type: 'Callout', label: 'Could not move 1 task' }), null)
  await clean(view)
})

test('a failure with nothing moved can be dismissed', async () => {
  const { view } = await draw(ready(), { refuse: { 'TASK-12': 'The board is locked.' } })
  await view.press(button('Select'))
  await view.toggle(pick('/TASK-12'))
  await view.select(target, 'Done')
  assert.ok(view.find({ type: 'Text', text: 'No task moved to Done' }))
  await view.press({ type: 'IconButton', label: 'Dismiss' })
  assert.equal(view.find({ type: 'Callout', label: 'Could not move 1 task' }), null)
  await clean(view)
})

test('an Undo that fails can be tried again', async () => {
  const { view, state } = await draw()
  await view.press(button('Select'))
  for (const id of ['TASK-12', 'TASK-15']) await view.toggle(pick(`/${id}`))
  await view.select(target, 'Done')
  state.refuse = { 'TASK-12': 'The board is locked.' }
  await view.press(button('Undo'))
  assert.ok(view.find({ type: 'Text', text: 'TASK-15 moved back' }))
  assert.match(view.find({ type: 'Callout', label: 'Could not move 1 task' })!.text, /TASK-12: The board is locked\./)
  state.refuse = {}
  await view.press(button('Undo'))
  assert.deepEqual(moves(view).at(-1), [null, 'TASK-12', 'To Do'])
  assert.ok(view.find({ type: 'Text', text: 'TASK-12 moved back' }))
  assert.equal(view.find(button('Undo')), null)
  await clean(view)
})

test('keeps both of two ticks that arrive before the panel draws again', async () => {
  const { view } = await draw()
  await view.press(button('Select'))
  await Promise.all([view.toggle(pick('/TASK-12')), view.toggle(pick('/TASK-15'))])
  assert.ok(view.find({ type: 'Text', text: '2 selected' }))
  await clean(view)
})

test('in a workspace, offers the statuses that the projects share and names the project', async () => {
  const [flowers, books, bikes] = workspaceProjects
  const projects = [flowers!, { ...books!, statuses: ['To Do', 'Printing', 'Done'] }, { ...bikes!, statuses: ['Open', 'Closed'] }]
  const { view } = await draw(workspace({ projects }), { refuse: { 'TASK-3': 'The board is locked.' } })
  await view.press(button('Select'))
  assert.equal(view.find(pick('flower-shop/TASK-2'))!.props.description, 'flower-shop · TASK-2 · website')
  await view.toggle(pick('flower-shop/TASK-1'))
  await view.toggle(pick('book-shop/TASK-1'))
  assert.deepEqual(options(view), ['(To Do)', 'Done'])
  await view.toggle(pick('bike-repair/TASK-1'))
  assert.equal(view.find(target)!.disabled, true)
  assert.ok(view.find({ type: 'Text', text: 'The projects of these tasks have no status in common.' }))
  await view.toggle(pick('bike-repair/TASK-1'))
  await view.toggle(pick('flower-shop/TASK-3'))
  await view.select(target, 'Done')
  assert.deepEqual(moves(view), [['flower-shop', 'TASK-1', 'Done'], ['flower-shop', 'TASK-3', 'Done'], ['book-shop', 'TASK-1', 'Done']])
  assert.match(view.find({ type: 'Callout', label: 'Could not move 1 task' })!.text, /flower-shop TASK-3: The board is locked\./)
  // Another project's tasks are another list.
  await view.select({ type: 'Select', label: 'Project' }, 'p:book-shop')
  assert.equal(view.find(target), null)
  await clean(view)
})

test('draws every scenario of selecting and moving', async () => {
  for (const scenario of Object.values(moving)) {
    const view = await mount(panel, { host: mockHost({ requests: scenario.requests as MockRequests }) })
    assert.ok(view.find({ type: 'Input', label: 'Search tasks' }))
    await clean(view)
  }
})
