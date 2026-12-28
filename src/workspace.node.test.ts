import assert from 'node:assert/strict'
import { access, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Discovery } from './cli.ts'
import { cli, fakeBoard, fakeWorkspace, list, listed, workspaceConfig, workspaceList } from './fake-orca.ts'
import { openSource, type SourceState } from './source.ts'
import { focusedProject, isProjectKey, orcaFor, workspaceFolder } from './workspace.ts'

const cleanups: (() => Promise<unknown>)[] = []
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean() })

const io: Discovery = { home: '/fake', shell: '/bin/zsh', executable: async path => path === cli, lookup: async () => cli }
const exists = (path: string) => access(path).then(() => true, () => false)

async function workspace() {
  const root = await fakeWorkspace()
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  return root
}

async function open(root: string) {
  const states: SourceState[] = []
  const source = await openSource(root, { workspace: true, backlogPath: cli, io, onState: state => states.push(state), onStale() {} })
  cleanups.push(() => source.close())
  return () => states.at(-1)
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out')
    await delay(10)
  }
}

const board = (state: SourceState | undefined) => {
  assert.ok(state && state.state === 'ready', `not ready: ${JSON.stringify(state)}`)
  return state.board
}
const isReady = (latest: () => SourceState | undefined) => () => latest()?.state === 'ready'
const tasks = (state: SourceState | undefined) => board(state).tasks.map(task => [task.project, task.id, task.onOtherBranch])

test('reads the projects and their own configs, and keeps two TASK-1 apart', async () => {
  const root = await workspace()
  await writeFile(join(root, 'book-shop/backlog/config.yml'), 'backlog_data_version: 1\nstatuses: ["To Do", "Sold"]\n')
  const latest = await open(root)
  await until(isReady(latest))
  assert.equal(board(latest()).workspace, true)
  // The root has no tasks, so it is not a choice.
  assert.deepEqual(board(latest()).projects.map(item => [item.key, item.name, item.path, item.statuses, item.error]), [
    ['flower-shop', 'flower-shop', join(root, 'flower-shop'), ['To Do', 'Done'], undefined],
    ['book-shop', 'book-shop', join(root, 'book-shop'), ['To Do', 'Sold'], undefined]
  ])
  assert.deepEqual(tasks(latest()), [['flower-shop', 'TASK-1', false], ['book-shop', 'TASK-1', false]])
})

test('lists the root as a project when it has tasks of its own', async () => {
  const root = await workspace()
  await writeFile(join(root, 'list.json'), list(listed('TASK-1', { project: '.' })))
  const latest = await open(root)
  await until(isReady(latest))
  assert.deepEqual(board(latest()).projects.map(item => item.key), ['.', 'flower-shop', 'book-shop'])
  assert.deepEqual(tasks(latest()), [['.', 'TASK-1', true]])
})

test('says which projects cannot be read, leaves out their tasks and keeps the others', async () => {
  const root = await workspace()
  await fakeBoard(join(root, 'old-shop'), 'statuses: ["To Do", "Done"]\n')
  await mkdir(join(root, 'empty-shop'))
  await writeFile(join(root, 'workspace.json'), workspaceList(root, 'flower-shop', 'old-shop', 'empty-shop',
    { id: 'gone-shop', error: "ENOENT: no such file or directory, realpath 'x'" }, { id: 'odd-shop', error: 'Something else.' }))
  await writeFile(join(root, 'list.json'), list(listed('TASK-1', { project: 'flower-shop' }), listed('TASK-1', { project: 'old-shop' })))
  const latest = await open(root)
  await until(isReady(latest))
  assert.deepEqual(board(latest()).projects.map(item => [item.key, item.error]), [
    ['flower-shop', undefined], ['old-shop', 'It needs an upgrade.'], ['empty-shop', 'It has no board in backlog/ or .backlog/.'],
    ['gone-shop', 'Its folder is missing.'], ['odd-shop', 'Something else.']
  ])
  assert.deepEqual(tasks(latest()), [['flower-shop', 'TASK-1', false]])
})

test('shows one unreadable entry for a key that two folders give, and leaves out its tasks', async () => {
  const root = await workspace()
  await writeFile(join(root, 'workspace.json'), workspaceList(root, 'flower-shop', 'book-shop',
    { id: 'book-shop', name: 'Second', path: join(root, 'more/book-shop'), error: 'Duplicate project name "book-shop".' }))
  const latest = await open(root)
  await until(isReady(latest))
  assert.deepEqual(board(latest()).projects.map(item => [item.key, item.name, item.error, item.folders]), [
    ['flower-shop', 'flower-shop', undefined, undefined],
    ['book-shop', 'book-shop', 'Two projects use this key. Rename one of the folders.', [join(root, 'book-shop'), join(root, 'more/book-shop')]]
  ])
  assert.deepEqual(tasks(latest()), [['flower-shop', 'TASK-1', false]])
})

test('runs nothing in a workspace whose own config lacks the version key', async () => {
  const root = await workspace()
  await writeFile(join(root, 'backlog/config.yml'), workspaceConfig.replace('backlog_data_version: 1\n', ''))
  const latest = await open(root)
  await until(() => latest()?.state === 'old-workspace')
  await delay(300)
  assert.equal(await exists(join(root, 'starts')), false)
  assert.equal(await exists(join(root, 'listed')), false)
})

test('reads the project list again only when the root config changes', async () => {
  const root = await workspace()
  const latest = await open(root)
  await until(isReady(latest))
  await delay(400)
  assert.equal(await readFile(join(root, 'listed'), 'utf8'), '.')
  await fakeBoard(join(root, 'bike-repair'))
  await writeFile(join(root, 'workspace.json'), workspaceList(root, 'flower-shop', 'book-shop', 'bike-repair'))
  await writeFile(join(root, 'backlog/config.yml'), `${workspaceConfig}# added\n`)
  await until(() => board(latest()).projects.length === 3)
  assert.equal(await readFile(join(root, 'listed'), 'utf8'), '..')
})

test('follows a change to a project config', async () => {
  const root = await workspace()
  const latest = await open(root)
  await until(isReady(latest))
  const config = join(root, 'book-shop/backlog/config.yml')
  await writeFile(config, 'statuses: ["To Do", "Done"]\n')
  await until(() => board(latest()).projects[1].error === 'It needs an upgrade.')
  assert.deepEqual(tasks(latest()), [['flower-shop', 'TASK-1', false]])
  await writeFile(config, 'backlog_data_version: 1\nstatuses: ["To Do", "Sold"]\n')
  await until(() => board(latest()).projects[1].statuses.at(-1) === 'Sold')
  assert.equal(tasks(latest()).length, 2)
})

test('keeps the last good read of a project config only for the same folder', async () => {
  const root = await workspace()
  const latest = await open(root)
  await until(isReady(latest))
  await fakeBoard(join(root, 'libs/book-shop'), 'backlog_data_version: 1\n')
  await writeFile(join(root, 'workspace.json'), workspaceList(root, 'flower-shop', { id: 'book-shop', path: join(root, 'libs/book-shop') }))
  await writeFile(join(root, 'backlog/config.yml'), `${workspaceConfig}# moved\n`)
  await until(() => board(latest()).projects[1].error === 'Its config.yml could not be read.')
  assert.equal(board(latest()).projects[1].path, join(root, 'libs/book-shop'))
  assert.deepEqual(tasks(latest()), [['flower-shop', 'TASK-1', false]])
})

test('takes the workspace folder only as an absolute path or one under ~/', () => {
  assert.equal(workspaceFolder('  ', '/home/me'), null)
  assert.equal(workspaceFolder('/srv/shops/', '/home/me'), '/srv/shops')
  assert.equal(workspaceFolder('~/shops', '/home/me'), '/home/me/shops')
  for (const setting of ['shops', '~shops', './shops']) assert.throws(() => workspaceFolder(setting, '/home/me'), /absolute path or start with ~\//)
})

const projects = [
  { key: '.', name: 'Shops', path: '/w' },
  { key: 'flower-shop', name: 'Flower Shop', path: '/w/flower-shop' },
  { key: 'stall', name: 'stall', path: '/w/flower-shop/stall' },
  { key: 'book-shop', name: 'book-shop', path: '/w/book-shop' }
]

test('matches the focus by folder, then by the Orca project folder, then by name', () => {
  const match = (path: string, orca?: { path: string; name: string }) => focusedProject(projects, { path, orca })
  assert.equal(match('/w/flower-shop/src'), 'flower-shop')
  assert.equal(match('/w/flower-shop/stall/src'), 'stall')
  assert.equal(match('/trees/a', { path: '/w/book-shop', name: 'stall' }), 'book-shop')
  assert.equal(match('/trees/a', { path: '/code/fs', name: 'FLOWER-SHOP' }), 'flower-shop')
  assert.equal(match('/trees/a', { path: '/code/fs', name: 'flower shop' }), 'flower-shop')
  // The folder wins over the name.
  assert.equal(match('/w/book-shop', { path: '/w/book-shop', name: 'stall' }), 'book-shop')
  // The root is never chosen, by path or by name.
  assert.equal(match('/w', { path: '/w', name: 'w' }), null)
  assert.equal(match('/trees/a', { path: '/code/shops', name: 'Shops' }), null)
  assert.equal(match('/w/flower-shopping'), null)
})

const orca = (name: string, path = `/code/${name}`) => ({ id: path, name, path })
const space = (...rows: { key: string; name?: string; path?: string; folders?: string[] }[]) =>
  ({ root: '/w', projects: rows.map(({ key, name = key, path = `/w/${key}`, ...rest }) => ({ key, name, path, ...rest })) })
const find = (board: ReturnType<typeof space>, key: string, ...repositories: ReturnType<typeof orca>[]) =>
  orcaFor(board.projects.find(item => item.key === key)!, repositories, board)

test('finds the Orca project by path, else by key, else by name, and says when the name is ambiguous', () => {
  const board = space({ key: 'flower-shop', name: 'Flower Shop' })
  const match = (...repositories: ReturnType<typeof orca>[]) => find(board, 'flower-shop', ...repositories)
  assert.deepEqual(match(orca('flower-shop'), orca('x', '/w/flower-shop')), { found: orca('x', '/w/flower-shop') })
  assert.deepEqual(match(orca('Flower-Shop')), { found: orca('Flower-Shop') })
  assert.deepEqual(match(orca('flower shop')), { found: orca('flower shop') })
  // The key comes first.
  assert.deepEqual(match(orca('flower shop'), orca('flower-shop')), { found: orca('flower-shop') })
  assert.deepEqual(match(orca('flower-shop'), orca('Flower-Shop', '/other')), { ambiguous: 'flower-shop' })
  assert.deepEqual(match(orca('book-shop')), { missing: true })
})

test('never takes by name a repository that is another project\'s folder, or the workspace folder', () => {
  const board = space({ key: 'app', name: 'web', path: '/w/apps/web' }, { key: 'web', path: '/w/libs/web' })
  assert.deepEqual(find(board, 'app', orca('web', '/w/libs/web')), { missing: true })
  assert.deepEqual(find(board, 'web', orca('web', '/w/libs/web')), { found: orca('web', '/w/libs/web') })
  assert.deepEqual(find(board, 'app', orca('web', '/w')), { missing: true })
  // Every folder of a repeated key counts, though it has one entry.
  const repeated = space({ key: 'app', name: 'web' }, { key: 'web', folders: ['/w/web', '/w/more/web'] })
  assert.deepEqual(find(repeated, 'app', orca('web', '/w/more/web')), { missing: true })
  // Nor one deeper inside it. The closest project folder decides.
  const nested = space({ key: 'book-shop', name: 'app' }, { key: 'flower-shop' }, { key: 'stall', path: '/w/flower-shop/stall' })
  assert.deepEqual(find(nested, 'book-shop', orca('app', '/w/flower-shop/packages/app')), { missing: true })
  assert.deepEqual(find(nested, 'stall', orca('stall', '/w/flower-shop/stall/code')), { found: orca('stall', '/w/flower-shop/stall/code') })
})

test('gives a repository that two projects reach by name to the one whose key matches', () => {
  const board = space({ key: 'site', name: 'web' }, { key: 'web' })
  assert.deepEqual(find(board, 'web', orca('web')), { found: orca('web') })
  assert.deepEqual(find(board, 'site', orca('web')), { shared: 'web' })
  const names = space({ key: 'a', name: 'web' }, { key: 'b', name: 'Web' })
  for (const key of ['a', 'b']) assert.deepEqual(find(names, key, orca('web')), { shared: 'web' })
  const cases = space({ key: 'web' }, { key: 'Web' })
  assert.deepEqual(find(cases, 'web', orca('web')), { shared: 'web' })
  // A project with a repository of its own leaves the name to the other.
  assert.deepEqual(find(board, 'site', orca('web'), orca('x', '/w/web')), { found: orca('web') })
})

test('takes only a slug as a project key', () => {
  for (const key of ['.', 'flower-shop', 'a.b_c', '9x']) assert.ok(isProjectKey(key), key)
  for (const key of ['', '-x', '..', 'a b', 'a/b', 'a;b', "a'b", '$(x)']) assert.ok(!isProjectKey(key), key)
})

test('keeps the board when the project list cannot be read again, and takes the next one', async () => {
  const root = await workspace()
  const latest = await open(root)
  await until(isReady(latest))
  await writeFile(join(root, 'workspace.json'), 'half written')
  await writeFile(join(root, 'backlog/config.yml'), `${workspaceConfig}# one\n`)
  await delay(500)
  assert.equal(board(latest()).projects.length, 2)
  await writeFile(join(root, 'workspace.json'), workspaceList(root, 'flower-shop'))
  await writeFile(join(root, 'backlog/config.yml'), `${workspaceConfig}# two\n`)
  await until(() => latest()?.state === 'ready' && board(latest()).projects.length === 1)
})
