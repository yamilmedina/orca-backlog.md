import assert from 'node:assert/strict'
import { access, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Discovery } from './cli.ts'
import { cli, fakeOrca, fakeRepo, list, listed } from './fake-orca.ts'
import type { ActionPreview, Snapshot } from './protocol.ts'
import activate, { deactivate } from './worker.ts'

const roots: string[] = []
afterEach(async () => {
  await deactivate()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const io = (lookupMs = 0): Discovery => ({
  home: '/fake', shell: '/bin/zsh',
  executable: async path => path === cli,
  lookup: async () => { await delay(lookupMs); throw new Error('not found') }
})

async function start(lookupMs = 0) {
  const one = await fakeRepo()
  const two = await fakeRepo()
  roots.push(one, two)
  const fake = fakeOrca({ one, two })
  await activate(fake.orca, io(lookupMs))
  const get = () => fake.request<Snapshot>('tasks.get')
  const until = async (check: (value: Snapshot) => boolean) => {
    const deadline = Date.now() + 5000
    for (;;) {
      const value = await get()
      if (check(value)) return value
      if (Date.now() > deadline) throw new Error(`Timed out: ${JSON.stringify(value)}`)
      await delay(10)
    }
  }
  const readyOn = (root: string) => until(value => value.state === 'ready' && value.board.root === root)
  await readyOn(one)
  return { one, two, fake, get, until, readyOn }
}

const exists = (path: string) => access(path).then(() => true, () => false)

test('a focus change right after a backlogPath change still wins', async () => {
  const run = await start(200)
  run.fake.changeSettings({ backlogPath: '/opt/part' })
  await delay(20)
  run.fake.changeSettings({ backlogPath: cli })
  await delay(50)
  run.fake.focus('two')
  await run.readyOn(run.two)
  await delay(1000)
  const value = await run.get()
  assert.equal(value.state === 'ready' && value.board.root, run.two)
})

const ref = { project: null, id: 'TASK-1' }
const startTask = { ...ref, agent: 'claude', action: 'start' }
const created = (fake: ReturnType<typeof fakeOrca>) => fake.calls.filter(call => call.method === 'workspace.create' || call.method === 'terminal.create')
const prepare = (run: Awaited<ReturnType<typeof start>>) => run.fake.request<ActionPreview>('tasks.prepare', startTask)

test('open refuses when the focus moves while it looks for the file', async () => {
  const run = await start()
  const opening = run.fake.request('tasks.open', ref)
  run.fake.focus('two')
  await assert.rejects(opening, /Focused workspace changed/)
  assert.deepEqual(run.fake.calls.filter(call => call.method === 'editor.open'), [])
})

test('prepare refuses when Orca reports another focus before the event arrives', async () => {
  const run = await start()
  run.fake.moveSilently('two')
  await assert.rejects(prepare(run), /Focused workspace changed/)
})

test('prepare refuses when the focus moves or the settings change while it prepares', async () => {
  for (const change of [
    (run: Awaited<ReturnType<typeof start>>) => run.fake.focus('two'),
    async (run: Awaited<ReturnType<typeof start>>) => { run.fake.changeSettings({ agents: 'claude' }); await delay(50) }
  ]) {
    const run = await start()
    // After the focus was read, so only the worker's own check can notice.
    run.fake.during.set('project.list', () => change(run))
    await assert.rejects(prepare(run), /Workspace or settings changed/)
    await deactivate()
  }
})

test('confirm refuses changed settings, even ones that leave the call alone', async () => {
  const run = await start()
  const preview = await prepare(run)
  run.fake.changeSettings({ showDone: true })
  await delay(50)
  await assert.rejects(run.fake.request('tasks.confirm', { token: preview.token }), /expired/)
  assert.deepEqual(created(run.fake), [])
})

test('confirm creates nothing when the focus moves while it checks again', async () => {
  const run = await start()
  const preview = await prepare(run)
  run.fake.during.set('project.list', () => run.fake.focus('two'))
  await assert.rejects(run.fake.request('tasks.confirm', { token: preview.token }), /expired/)
  assert.deepEqual(created(run.fake), [])
})

test('refuses an archived task', async () => {
  const run = await start()
  await writeFile(join(run.one, 'list.json'), list(listed('TASK-1', { archived: true })))
  await run.until(value => value.state === 'ready' && value.board.tasks[0].archived)
  await assert.rejects(run.fake.request('tasks.open', ref), /not on the board/)
  await assert.rejects(prepare(run), /not on the board/)
})

test('does not read a remote workspace, even if its path holds a board here', async () => {
  const one = await fakeRepo()
  roots.push(one)
  const fake = fakeOrca({ one })
  fake.hosts.one = 'ssh:box'
  await activate(fake.orca, io())
  const value = await fake.request<Snapshot>('tasks.get')
  assert.equal(value.state === 'no-backlog' && value.message, 'Boards in remote workspaces are not supported.')
  assert.equal(await exists(join(one, 'starts')), false)
})

test('applies a settings change without restarting the CLI', async () => {
  const run = await start()
  run.fake.changeSettings({ showDone: true, startCommand: 'make {id}', agents: 'codex' })
  const value = await run.until(value => value.state === 'ready' && value.options.showDone)
  assert.deepEqual(value.state === 'ready' && value.options, { showDone: true, agents: ['codex'], dispatchBlocked: true })
  await delay(100)
  assert.equal(await readFile(join(run.one, 'starts'), 'utf8'), '.')
})

test('restarts the CLI when backlogPath changes', async () => {
  const run = await start()
  run.fake.changeSettings({ backlogPath: '/opt/nowhere' })
  await run.until(value => value.state === 'cli-missing')
  run.fake.changeSettings({ backlogPath: cli })
  await run.readyOn(run.one)
  assert.equal(await readFile(join(run.one, 'starts'), 'utf8'), '..')
})
