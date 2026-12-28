import assert from 'node:assert/strict'
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { Discovery } from './cli.ts'
import { openSource, type SourceState } from './source.ts'

const cli = fileURLToPath(new URL('./fixtures/backlog.cjs', import.meta.url))
const recorded = readFile(new URL('./fixtures/list-2.1.1.json', import.meta.url), 'utf8')
const io = (found = true): Discovery => ({ home: '/fake', shell: '/bin/zsh', executable: async path => found && path === cli, lookup: async () => cli })
const config = 'backlog_data_version: 1\nproject_name: "Demo"\nstatuses: ["To Do", "In Progress", "Done"]\n'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean() })

async function repo(files: Record<string, string>): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'backlog-source-')))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), content)
  }
  return root
}

async function open(root: string, found = true, settledMs?: number) {
  const states: SourceState[] = []
  let stale = 0
  const source = await openSource(root, { backlogPath: cli, io: io(found), settledMs, onState: state => states.push(state), onStale: () => stale++ })
  cleanups.push(() => source.close())
  return { source, states, latest: () => states.at(-1), stale: () => stale }
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out')
    await delay(10)
  }
}

const exists = (path: string) => access(path).then(() => true, () => false)
const ready = (state: SourceState | undefined) => {
  assert.ok(state && state.state === 'ready', `not ready: ${JSON.stringify(state)}`)
  return state.board
}

test('builds a board from the recorded list and marks tasks without a file here', async () => {
  const files: Record<string, string> = { 'backlog/config.yml': config, 'list.json': await recorded }
  for (const id of ['1', '2', '3', '1.1', '1.1.1', '4', '5']) files[`backlog/tasks/task-${id} - x.md`] = ''
  const root = await repo(files)
  const { latest, source } = await open(root)
  await until(() => latest()?.state === 'ready')
  const board = ready(latest())
  assert.equal(board.root, root)
  assert.deepEqual(board.projects.map(project => [project.key, project.name, project.statuses]), [[null, 'Demo', ['To Do', 'In Progress', 'Done']]])
  assert.deepEqual(board.tasks.map(task => [task.id, task.onOtherBranch]), [['TASK-1', false], ['TASK-2', false], ['TASK-3', false], ['TASK-1.1', false], ['TASK-1.1.1', false], ['TASK-4', false], ['TASK-5', false], ['TASK-6', true]])
  assert.ok(board.tasks.every(task => task.project === null))
  await source.close()
  assert.ok(await exists(join(root, 'watch.stopped')))
})

test('follows list and config changes', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': await recorded })
  const { latest } = await open(root)
  await until(() => latest()?.state === 'ready')
  await writeFile(join(root, 'list.json'), (await recorded).replace('Add login rate limit', 'Renamed'))
  await until(() => ready(latest()).tasks[0].title === 'Renamed')
  await writeFile(join(root, 'backlog/config.yml'), `${config}priorities: [Urgent]\n`)
  await until(() => ready(latest()).projects[0].priorities[0] === 'Urgent')
})

test('says why there is no board, without starting the CLI', async () => {
  for (const [files, found, state] of [
    [{ 'notes.md': '' }, true, 'no-backlog'],
    [{ 'backlog.config.yml': config }, true, 'unsupported-layout'],
    [{ 'backlog/config.yml': config }, false, 'cli-missing']
  ] as const) {
    const root = await repo({ ...files })
    const { latest, stale } = await open(root, found)
    await until(() => latest()?.state === state)
    await delay(500)
    assert.equal(stale(), 0)
    assert.equal(await exists(join(root, 'watch.pid')), false)
  }
})

test('reports an old list and a CLI that stops', async () => {
  const old = await repo({ 'backlog/config.yml': config, 'list.json': await readFile(new URL('./fixtures/list-1.57.4.json', import.meta.url), 'utf8') })
  const first = await open(old)
  await until(() => first.latest()?.state === 'old-version')
  const broken = await repo({ 'backlog/config.yml': config, fail: 'fixture failure' })
  const second = await open(broken)
  await until(() => second.latest()?.state === 'cli-error')
  assert.match(JSON.stringify(second.latest()), /fixture failure/)
  // Nothing changed, so it must not ask to be restarted over and over.
  await delay(500)
  assert.equal(second.stale(), 0)
  // A config fix is a reason to try again.
  await writeFile(join(broken, 'backlog/config.yml'), `${config}priorities: [Urgent]\n`)
  await until(() => second.stale() === 1)
})

test('asks to be restarted when the board folder goes away or a board appears', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': await recorded })
  const first = await open(root)
  await until(() => first.latest()?.state === 'ready')
  await rm(join(root, 'backlog'), { recursive: true })
  await until(() => first.stale() === 1)
  const empty = await repo({ 'notes.md': '' })
  const second = await open(empty)
  await mkdir(join(empty, '.backlog'))
  await writeFile(join(empty, '.backlog/config.yml'), config)
  await until(() => second.stale() === 1)
})

test('a CLI that dies with its folder asks for a restart instead of showing an error', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': await recorded })
  const { latest, stale, states } = await open(root)
  await until(() => latest()?.state === 'ready')
  await rm(join(root, 'backlog'), { recursive: true })
  await writeFile(join(root, 'fail'), 'No Backlog.md project found.')
  await until(() => stale() === 1)
  await delay(300)
  assert.deepEqual(states.filter(state => state.state === 'cli-error'), [])
  assert.equal(stale(), 1)
})

const starts = async (root: string) => (await readFile(join(root, 'starts'), 'utf8').catch(() => '')).length
const kill = async (root: string) => process.kill(Number(await readFile(join(root, 'watch.pid'), 'utf8')), 'SIGKILL')
const simple = (title: string) => JSON.stringify({ schemaVersion: 3, kind: 'task-list', tasks: [{ id: 'TASK-1', title, status: 'To Do', labels: [] }] })
const titled = (state: SourceState | undefined, title: string) => state?.state === 'ready' && state.board.tasks[0].title === title

test('reopens a watch that exits while the board is there, however often, if each one stayed up', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0') })
  const { latest, states, stale } = await open(root, true, 100)
  await until(() => titled(latest(), '0'))
  for (let round = 1; round <= 5; round++) {
    const before = await starts(root)
    await delay(150)
    await kill(root)
    await writeFile(join(root, 'list.json'), simple(String(round)))
    await until(() => titled(latest(), String(round)))
    assert.equal(await starts(root), before + 1)
  }
  assert.ok(states.every(state => state.state === 'ready'))
  assert.equal(stale(), 0)
})

test('gives up on a CLI that prints one list and exits', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0'), once: '' })
  const { latest } = await open(root)
  await until(() => latest()?.state === 'cli-error')
  await delay(1000)
  assert.equal(await starts(root), 4)
})

test('gives up after three reopenings in a row, and tries again when the config changes back', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0') })
  const { latest, stale } = await open(root)
  await until(() => titled(latest(), '0'))
  await writeFile(join(root, 'backlog/config.yml'), 'backlog_data_version: 1\nstatuses: [')
  await writeFile(join(root, 'fail'), 'broken config')
  await kill(root)
  await until(() => latest()?.state === 'cli-error')
  await delay(1000)
  assert.equal(await starts(root), 4)
  assert.equal(stale(), 0)
  await rm(join(root, 'fail'))
  await writeFile(join(root, 'backlog/config.yml'), config)
  await until(() => stale() === 1)
})

test('does not reopen for an old version or a wrong schema, nor after close', async () => {
  for (const schemaVersion of [1, 2, 4]) {
    const root = await repo({ 'backlog/config.yml': config, 'list.json': JSON.stringify({ schemaVersion, kind: 'task-list', tasks: [] }) })
    const { latest } = await open(root)
    await until(() => latest()?.state === (schemaVersion < 3 ? 'old-version' : 'schema-error'))
    await delay(900)
    assert.equal(await starts(root), 1)
  }
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0') })
  const { latest, source } = await open(root)
  await until(() => titled(latest(), '0'))
  await kill(root)
  await delay(100)
  await source.close()
  await delay(900)
  assert.equal(await starts(root), 1)
})

const old = 'project_name: "Old board"\nstatuses: ["To Do", "Done"]\n'

test('does not start the CLI on a 1.x board, and asks to be restarted when config.yml changes', async () => {
  for (const folder of ['backlog', '.backlog']) {
    const root = await repo({ [`${folder}/config.yml`]: old, 'list.json': simple('0') })
    const { latest, stale } = await open(root)
    await until(() => latest()?.state === 'old-board')
    await delay(300)
    assert.equal(stale(), 0)
    await writeFile(join(root, folder, 'config.yml'), `backlog_data_version: 1\n${old}`)
    await until(() => stale() === 1)
    assert.equal(await starts(root), 0)
  }
})

test('asks to be restarted when a board it reads loses the key', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0') })
  const { latest, stale } = await open(root)
  await until(() => titled(latest(), '0'))
  await writeFile(join(root, 'backlog/config.yml'), old)
  await until(() => stale() === 1)
})

test('does not reopen a stopped watch on a board that lost the key', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0') })
  const { latest } = await open(root)
  await until(() => titled(latest(), '0'))
  await kill(root)
  // Inside the pause before the watch is reopened. The restart this asks for is not carried out here.
  await delay(100)
  await writeFile(join(root, 'backlog/config.yml'), old)
  await delay(900)
  assert.equal(await starts(root), 1)
})

test('does not start the CLI when config.yml cannot be read', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0') })
  await chmod(join(root, 'backlog/config.yml'), 0)
  const { latest } = await open(root)
  await until(() => latest()?.state === 'cli-error')
  assert.match(JSON.stringify(latest()), /backlog\/config\.yml/)
  await delay(300)
  assert.equal(await starts(root), 0)
})

test('kills a watch that ignores SIGTERM', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0'), stubborn: '' })
  const { latest, source } = await open(root)
  await until(() => titled(latest(), '0'))
  const pid = Number(await readFile(join(root, 'watch.pid'), 'utf8'))
  const closing = source.close().then(() => true)
  const closed = await Promise.race([closing, delay(3000).then(() => false)])
  if (!closed) process.kill(pid, 'SIGKILL')
  assert.ok(closed, 'close did not finish')
  assert.throws(() => process.kill(pid, 0))
})

test('sees milestone edits, also of a milestones folder made later', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0') })
  const { latest } = await open(root)
  await until(() => titled(latest(), '0'))
  const titles = () => ready(latest()).projects[0].milestones.map(item => item.title).join()
  await mkdir(join(root, 'backlog/milestones'))
  await delay(300)
  const file = join(root, 'backlog/milestones/m-0 - beta.md')
  await writeFile(file, '---\nid: m-0\ntitle: "Beta"\n---\n')
  await until(() => titles() === 'Beta')
  await writeFile(file, '---\nid: m-0\ntitle: "Renamed"\n---\n')
  await until(() => titles() === 'Renamed')
})

test('keeps the last good board while the config is half written', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'list.json': simple('0') })
  const { latest } = await open(root)
  await until(() => titled(latest(), '0'))
  for (const half of ['backlog_data_version: 1\nstatuses: ["To Do", ', 'backlog_data_version: 1\nproject_name: "Demo"\n']) {
    await writeFile(join(root, 'backlog/config.yml'), half)
    await delay(500)
    assert.deepEqual(ready(latest()).projects[0].statuses, ['To Do', 'In Progress', 'Done'])
    // Tasks keep coming under it.
    await writeFile(join(root, 'list.json'), simple(half))
    await until(() => titled(latest(), half))
  }
})
