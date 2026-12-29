import assert from 'node:assert/strict'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Discovery } from './cli.ts'
import { cli, fakeOrca, fakeRepo, fakeWorkspace, listed, workspaceConfig } from './fake-orca.ts'
import type { Snapshot } from './protocol.ts'
import activate, { deactivate } from './worker.ts'

const roots: string[] = []
afterEach(async () => {
  await deactivate()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const io: Discovery = { home: '/fake', shell: '/bin/zsh', executable: async path => path === cli, lookup: async () => cli }

async function start(...made: string[]) {
  roots.push(...made)
  const fake = fakeOrca(Object.fromEntries(made.map((root, index) => [`w${index}`, root])))
  await activate(fake.orca, io)
  const until = async (check: (value: Extract<Snapshot, { state: 'ready' }>) => boolean) => {
    const deadline = Date.now() + 5000
    for (;;) {
      const value = await fake.request<Snapshot>('tasks.get')
      if (value.state === 'ready' && check(value)) return value.board
      if (Date.now() > deadline) throw new Error(`Timed out: ${JSON.stringify(value)}`)
      await delay(10)
    }
  }
  await until(() => true)
  return { fake, until, move: (input: object) => fake.request('tasks.move', { root: made[0], project: null, id: 'TASK-1', status: 'Done', ...input }) }
}

const edits = (root: string) => readFile(join(root, 'edits'), 'utf8').then(text => text.trim().split('\n').map(line => JSON.parse(line)), () => [])

test('moves a task with fixed arguments, and the board follows', async () => {
  const root = await fakeRepo()
  const run = await start(root)
  // The board's own spelling is used, whatever the case that was asked for.
  assert.deepEqual(await run.move({ status: 'done' }), { moved: true })
  assert.deepEqual(await edits(root), [['task', 'edit', 'TASK-1', '--status=Done', '--force']])
  await run.until(({ board }) => board.tasks[0]!.status === 'Done')
})

test('refuses a status that the board does not have, and a task that is not on it', async () => {
  const root = await fakeRepo(listed('TASK-1'), listed('TASK-2'), listed('TASK-3', { archived: true }))
  const run = await start(root)
  for (const status of ['Nope', '--force', '', 3, undefined]) await assert.rejects(run.move({ status }), /has no such status/)
  await assert.rejects(run.move({ id: 'TASK-9' }), /not on the board/)
  await assert.rejects(run.move({ id: 'TASK-3' }), /not on the board/)
  await assert.rejects(run.move({ project: 'x' }), /not on the board/)
  await assert.rejects(run.move({ id: 'TASK-2' }), /only on another branch/)
  assert.deepEqual(await edits(root), [])
})

test('refuses a task of the board that was shown before, though this one has the same id', async () => {
  const [one, two] = [await fakeRepo(), await fakeRepo()]
  const run = await start(one, two)
  run.fake.focus('w1')
  await assert.rejects(run.move({}), /not on the board/)
  await run.until(({ board }) => board.root === two)
  await assert.rejects(run.move({}), /not on the board/)
  assert.deepEqual([await edits(one), await edits(two)], [[], []])
})

test('finishes a task that has open checks', async () => {
  const root = await fakeRepo()
  const run = await start(root)
  await writeFile(join(root, 'open-checks-TASK-1'), '')
  assert.deepEqual(await run.move({}), { moved: true })
  await run.until(({ board }) => board.tasks[0]!.status === 'Done')
})

test('says why the CLI refused', async () => {
  const root = await fakeRepo()
  const run = await start(root)
  await writeFile(join(root, 'refuse-TASK-1'), 'The board is locked.\nNo changes were applied.\n')
  await assert.rejects(run.move({}), { message: 'The board is locked.' })
})

test('moves a task of a workspace in its own project, run from the workspace folder', async () => {
  const root = await fakeWorkspace()
  const run = await start(root)
  await run.move({ project: 'book-shop' })
  assert.deepEqual(await edits(root), [['--project=book-shop', 'task', 'edit', 'TASK-1', '--status=Done', '--force']])
  const board = await run.until(({ board }) => board.tasks.some(task => task.status === 'Done'))
  assert.deepEqual(board.tasks.map(task => [task.project, task.status]), [['flower-shop', 'To Do'], ['book-shop', 'Done']])
})

test('never runs the CLI on a board that went back to the 1.x format', async () => {
  const root = await fakeWorkspace()
  const run = await start(root)
  await writeFile(join(root, 'book-shop/backlog/config.yml'), 'statuses: ["To Do", "Done"]\n')
  await assert.rejects(run.move({ project: 'book-shop' }), /needs an upgrade|not on the board/)
  await writeFile(join(root, 'backlog/config.yml'), workspaceConfig.replace('backlog_data_version: 1\n', ''))
  await assert.rejects(run.move({ project: 'flower-shop' }), /needs an upgrade|not on the board/)
  assert.deepEqual(await edits(root), [])
  const repo = await fakeRepo()
  await deactivate()
  const single = await start(repo)
  await writeFile(join(repo, 'backlog/config.yml'), 'statuses: ["To Do", "Done"]\n')
  await assert.rejects(single.move({}), /needs an upgrade|not on the board/)
  assert.deepEqual(await edits(repo), [])
})

test('never edits another workspace while the Workspace folder setting changes', async () => {
  // Both have the same projects and ids, and the focused folder has no board of its own.
  const [one, two, code] = [await fakeWorkspace(), await fakeWorkspace(), await fakeRepo()]
  await rm(join(code, 'backlog'), { recursive: true })
  roots.push(one, two, code)
  const fake = fakeOrca({ code })
  fake.changeSettings({ workspacePath: one })
  await activate(fake.orca, io)
  const shows = async (root: string) => { const value = await fake.request<Snapshot>('tasks.get'); return value.state === 'ready' && value.board.root === root }
  while (!await shows(one)) await delay(10)
  fake.changeSettings({ workspacePath: two })
  const answers: string[] = []
  while (!await shows(two)) {
    answers.push(await fake.request('tasks.move', { root: one, project: 'book-shop', id: 'TASK-1', status: 'Done' }).then(() => 'moved', error => String(error.message)))
    await delay(1)
  }
  assert.deepEqual(await edits(two), [])
  assert.ok(answers.every(answer => answer === 'moved' || /not on the board/.test(answer)), answers.join())
})
