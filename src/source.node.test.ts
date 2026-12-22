import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import type { Discovery } from './cli.ts'
import { openSource, type SourceState } from './source.ts'

const cli = fileURLToPath(new URL('./fixtures/backlog.cjs', import.meta.url))
const recorded = readFile(new URL('./fixtures/list-2.0.5.json', import.meta.url), 'utf8')
const io = (found = true): Discovery => ({ home: '/fake', shell: '/bin/zsh', executable: async path => found && path === cli, lookup: async () => cli })
const config = 'project_name: "Demo"\nstatuses: ["To Do", "In Progress", "Done"]\n'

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

async function open(root: string, found = true) {
  const states: SourceState[] = []
  let stale = 0
  const source = await openSource(root, { backlogPath: cli, io: io(found), onState: state => states.push(state), onStale: () => stale++ })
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

test('reports a 1.x list and a CLI that stops', async () => {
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
