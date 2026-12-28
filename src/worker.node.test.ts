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
  assert.deepEqual(value.state === 'ready' && value.options, { showDone: true, agents: ['codex'] })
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

type Run = Awaited<ReturnType<typeof start>>
type Made = { created: true; go?: 'agent' | 'worktree' }
const answerCreate = (run: Run, result: object) => { run.fake.answers['workspace.create'] = () => result }
async function create(run: Run, action = 'start') {
  const preview = await run.fake.request<ActionPreview>('tasks.prepare', { ...startTask, action })
  const made = await run.fake.request<Made>('tasks.confirm', { token: preview.token })
  return { token: preview.token, made }
}
const go = (run: Run, token: string) => run.fake.request('tasks.go', { token })
const NAVIGATION = ['terminal.focus', 'workspace.open']
const moves = (run: Run) => run.fake.calls.filter(call => NAVIGATION.includes(call.method)).map(call => [call.method, call.params])
const fail = (message: string) => () => { throw new Error(message) }

test('goes to the agent it started, only when asked and as often as asked', async () => {
  for (const action of ['start', 'worktree']) {
    const run = await start()
    answerCreate(run, { workspaceId: 'new', terminalId: 'term-1' })
    run.fake.answers['terminal.focus'] = () => ({ focused: true })
    const { token, made } = await create(run, action)
    assert.equal(made.go, 'agent')
    // Nothing switches by itself.
    assert.ok(!('open' in (created(run.fake)[0]!.params as object)))
    assert.deepEqual(moves(run), [])
    await go(run, token)
    await go(run, token)
    assert.deepEqual(moves(run), [['terminal.focus', { terminalId: 'term-1' }], ['terminal.focus', { terminalId: 'term-1' }]])
    await deactivate()
  }
})

test('goes to the worktree when the create names no terminal', async () => {
  const run = await start()
  answerCreate(run, { workspaceId: 'new' })
  const { token, made } = await create(run)
  assert.equal(made.go, 'worktree')
  await go(run, token)
  assert.deepEqual(moves(run), [['workspace.open', { workspaceId: 'new' }]])
})

test('shows the worktree when the terminal cannot be focused', async () => {
  for (const focus of [() => ({ focused: false }), fail('No terminal with that id.')]) {
    const run = await start()
    answerCreate(run, { workspaceId: 'new', terminalId: 'term-1' })
    run.fake.answers['terminal.focus'] = focus
    const { token } = await create(run)
    await go(run, token)
    assert.deepEqual(moves(run).map(([method]) => method), NAVIGATION)
    await deactivate()
  }
})

test('says so when neither the terminal nor the worktree can be shown', async () => {
  const run = await start()
  answerCreate(run, { workspaceId: 'new', terminalId: 'term-1' })
  run.fake.answers['terminal.focus'] = fail('No terminal with that id.')
  run.fake.answers['workspace.open'] = fail('No workspace with that id.')
  const { token } = await create(run)
  await assert.rejects(go(run, token), /closed or removed.*No workspace with that id/)
})

test('goes only where it created or found something itself', async () => {
  const run = await start()
  answerCreate(run, { workspaceId: 'new', terminalId: 'term-1' })
  const plain = await prepare(run)
  for (const input of [{ token: plain.token }, { token: 'made-up' }, { workspaceId: 'two' }, { terminalId: 'other' }]) {
    await assert.rejects(run.fake.request('tasks.go', input), /no longer offered/)
  }
  assert.deepEqual(moves(run), [])
  // Also while the worker holds somewhere to go.
  await create(run)
  for (const input of [{ token: 'made-up' }, { workspaceId: 'two' }]) await assert.rejects(run.fake.request('tasks.go', input), /no longer offered/)
  assert.deepEqual(moves(run), [])
})

test('offers only what this Orca can do, and creates either way', async () => {
  for (const [missing, offered] of [[['terminal.focus'], 'worktree'], [['workspace.open'], 'agent'], [NAVIGATION, undefined]] as const) {
    const run = await start()
    for (const method of missing) run.fake.missing.add(method)
    answerCreate(run, { workspaceId: 'new', terminalId: 'term-1' })
    const { made } = await create(run)
    assert.equal(made.go, offered)
    assert.equal(created(run.fake).length, 1)
    await deactivate()
  }
})

test('keeps going when the focus change it causes arrives during the call', async () => {
  const run = await start()
  answerCreate(run, { workspaceId: 'two' })
  const { token } = await create(run)
  run.fake.during.set('workspace.open', async () => { run.fake.focus('two'); await run.readyOn(run.two) })
  assert.deepEqual(await go(run, token), { went: true })
  // A press that lands after the focus moved, before the panel redrew, works too.
  assert.deepEqual(await go(run, token), { went: true })
})

test('gives no button for a custom Start command', async () => {
  const run = await start()
  run.fake.changeSettings({ startCommand: 'make {id}' })
  await delay(50)
  run.fake.answers['terminal.create'] = () => ({ terminalId: 'term-1' })
  const { token, made } = await create(run)
  assert.equal(made.go, undefined)
  await assert.rejects(go(run, token), /no longer offered/)
})

// The focused workspace, then other worktrees of its project.
const worktrees = (run: Run, ...others: [name: string, lastActivityAt?: number | null][]) => {
  const row = (id: string, path: string, name: string) => ({ id, path, kind: 'worktree', name, branch: 'main', hostId: 'local', projectId: 'project-one' })
  run.fake.answers['workspace.list'] = () => ({ truncated: false, workspaces: [row('one', run.one, 'one'), ...others.map(([name, lastActivityAt]) => ({
    ...row(`id-${name}`, `/trees/${name}`, name),
    ...(lastActivityAt === undefined ? {} : { status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt } })
  }))] })
}

test('goes to an existing worktree without creating anything', async () => {
  const run = await start()
  worktrees(run, ['task-1'])
  const preview = await prepare(run)
  assert.deepEqual([preview.existing, preview.canOpenExisting], ['task-1', true])
  await go(run, preview.token)
  assert.deepEqual(moves(run), [['workspace.open', { workspaceId: 'id-task-1' }]])
  assert.deepEqual(created(run.fake), [])
})

test('of several existing worktrees, offers the one used last, else the highest number', async () => {
  const run = await start()
  for (const [rows, best] of [
    [[['task-1', 50], ['task-1-2', 90], ['task-1-3', 70]], 'task-1-2'],
    [[['task-1-10', null], ['task-1-9'], ['task-1-2', 1]], 'task-1-2'],
    [[['task-1-9'], ['task-1-10', null], ['task-1']], 'task-1-10']
  ] as const) {
    worktrees(run, ...rows.map(row => [...row] as [string, number?]))
    const preview = await prepare(run)
    assert.equal(preview.existing, best)
    await go(run, preview.token)
    assert.deepEqual(moves(run).at(-1), ['workspace.open', { workspaceId: `id-${best}` }])
  }
  // The activity comes only when asked for.
  assert.ok(run.fake.calls.some(call => call.method === 'workspace.list' && (call.params as { includeStatus?: boolean } | undefined)?.includeStatus))
})

test('warns about an existing worktree without a button when Orca cannot open it', async () => {
  const run = await start()
  run.fake.missing.add('workspace.open')
  worktrees(run, ['task-1'])
  const preview = await prepare(run)
  assert.deepEqual([preview.existing, preview.canOpenExisting], ['task-1', undefined])
})

test('a creation that returns late does not take the place of a newer offer', async () => {
  const run = await start()
  answerCreate(run, { workspaceId: 'new', terminalId: 'term-1' })
  let newer: ActionPreview | undefined
  // Orca gives up on a slow request while the worker carries on, and the panel prepares again.
  run.fake.during.set('workspace.create', async () => { worktrees(run, ['task-1']); newer = await prepare(run) })
  const { token, made } = await create(run)
  assert.equal(made.go, undefined)
  await assert.rejects(go(run, token), /no longer offered/)
  await go(run, newer!.token)
  assert.deepEqual(moves(run), [['workspace.open', { workspaceId: 'id-task-1' }]])
})

test('a late creation with nothing newer on offer is still offered', async () => {
  const run = await start()
  answerCreate(run, { workspaceId: 'new' })
  run.fake.during.set('workspace.create', async () => { await prepare(run) })
  const { token, made } = await create(run)
  assert.equal(made.go, 'worktree')
  await go(run, token)
})

test('the newer of two creations is offered, whichever returns first', async () => {
  for (const newerReturnsFirst of [true, false]) {
    const run = await start()
    const releases: (() => void)[] = []
    const held = () => new Promise<void>(resolve => releases.push(resolve))
    const slow = async () => {
      const preview = await prepare(run)
      run.fake.during.set('workspace.create', held)
      const count = releases.length
      const made = run.fake.request<Made>('tasks.confirm', { token: preview.token })
      while (releases.length === count) await delay(5)
      return { token: preview.token, made }
    }
    answerCreate(run, { workspaceId: 'new' })
    const older = await slow()
    const newer = await slow()
    for (const index of newerReturnsFirst ? [1, 0] : [0, 1]) {
      releases[index]!()
      await [older, newer][index]!.made
    }
    await go(run, newer.token)
    await assert.rejects(go(run, older.token), /no longer offered/)
    await deactivate()
  }
})

// Orca keeps the requested name as the display name and suffixes only the folder.
const sameName = (run: Run, ...rows: [folder: string, name?: string, lastActivityAt?: number][]) => {
  const row = (id: string, path: string, name: string) => ({ id, path, kind: 'worktree', name, branch: 'main', hostId: 'local', projectId: 'project-one' })
  run.fake.answers['workspace.list'] = () => ({ truncated: false, workspaces: [row('one', run.one, 'one'), ...rows.map(([folder, name = 'task-1', lastActivityAt]) => ({
    ...row(`id-${folder}`, `/trees/${folder}`, name),
    ...(lastActivityAt === undefined ? {} : { status: { state: 'inactive', unread: false, terminalCount: 0, lastActivityAt } })
  }))] })
}

test('names the folder, so that worktrees with the same display name can be told apart', async () => {
  const run = await start()
  for (const [rows, shown, id] of [
    [[['task-1-2'], ['task-1']], 'task-1-2', 'id-task-1-2'],
    [[['task-1', 'task-1', 9], ['task-1-2', 'task-1', 5]], 'task-1', 'id-task-1'],
    [[['task-1'], ['task-1-2'], ['task-1-10']], 'task-1-10', 'id-task-1-10'],
    // A renamed display name with a matching folder, and a matching name in an unrelated folder.
    [[['task-1-3', 'Renamed by hand']], 'task-1-3', 'id-task-1-3'],
    [[['elsewhere', 'task-1']], 'task-1', 'id-elsewhere']
  ] as const) {
    sameName(run, ...rows.map(row => [...row] as [string, string?, number?]))
    const preview = await prepare(run)
    assert.equal(preview.existing, shown)
    await go(run, preview.token)
    assert.deepEqual(moves(run).at(-1), ['workspace.open', { workspaceId: id }])
  }
})

test('prepares with the plain list when Orca cannot give the status', async () => {
  for (const action of ['start', 'worktree']) {
    const run = await start()
    worktrees(run, ['task-1'])
    const plain = run.fake.answers['workspace.list']!
    run.fake.answers['workspace.list'] = params => {
      if ((params as { includeStatus?: boolean } | undefined)?.includeStatus) throw new Error('Status is unavailable.')
      return plain()
    }
    const { made } = await create({ ...run }, action)
    assert.equal(created(run.fake).length, 1)
    assert.ok(made.created)
    assert.equal((await prepare(run)).existing, 'task-1')
    await deactivate()
  }
})

test('offers no button to the worktree that is already open', async () => {
  const run = await start()
  const row = { id: 'one', path: run.one, kind: 'worktree', name: 'task-1', branch: 'main', hostId: 'local', projectId: 'project-one' }
  run.fake.answers['workspace.list'] = () => ({ truncated: false, workspaces: [row] })
  const preview = await prepare(run)
  assert.deepEqual([preview.existing, preview.canOpenExisting], ['task-1', undefined])
  await assert.rejects(go(run, preview.token), /no longer offered/)
})

test('never starts the CLI on a 1.x board, and opens it by itself once it is upgraded', async () => {
  const one = await fakeRepo()
  const two = await fakeRepo()
  roots.push(one, two)
  await writeFile(join(one, 'backlog/config.yml'), 'statuses: ["To Do", "Done"]\n')
  const fake = fakeOrca({ one, two })
  await activate(fake.orca, io())
  const until = async (check: (value: Snapshot) => boolean) => {
    const deadline = Date.now() + 5000
    for (;;) {
      const value = await fake.request<Snapshot>('tasks.get')
      if (check(value)) return
      if (Date.now() > deadline) throw new Error(`Timed out: ${JSON.stringify(value)}`)
      await delay(10)
    }
  }
  const asked = () => until(value => value.state === 'old-board')
  await asked()
  fake.focus('two')
  await until(value => value.state === 'ready')
  fake.focus('one')
  await asked()
  // A new CLI path restarts the reading.
  fake.changeSettings({ backlogPath: '/opt/nowhere' })
  await until(value => value.state === 'cli-missing')
  fake.changeSettings({ backlogPath: cli })
  await asked()
  await delay(300)
  assert.equal(await exists(join(one, 'starts')), false)
  await writeFile(join(one, 'backlog/config.yml'), 'backlog_data_version: 1\nstatuses: ["To Do", "Done"]\n')
  await until(value => value.state === 'ready' && value.board.root === one)
})
