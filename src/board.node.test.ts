import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { configList, isUpgraded, locateBoard, readProject, taskFile, taskFileIds, watchBoard } from './board.ts'

const made: string[] = []
afterEach(async () => { for (const path of made.splice(0)) await rm(path, { recursive: true, force: true }) })

async function repo(files: Record<string, string>): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'backlog-board-')))
  made.push(root)
  for (const [name, content] of Object.entries(files)) {
    await mkdir(join(root, name, '..'), { recursive: true })
    await writeFile(join(root, name), content)
  }
  return root
}

async function until(check: () => boolean): Promise<void> {
  const deadline = Date.now() + 5000
  while (!check()) {
    if (Date.now() > deadline) throw new Error('Timed out')
    await delay(10)
  }
}

const config = 'project_name: "Demo"\nstatuses: ["To Do", "In Review", "Done"]\n'

test('finds a board in backlog/ or .backlog/, backlog/ first', async () => {
  for (const [files, folder] of [
    [{ 'backlog/config.yml': config }, 'backlog'],
    [{ '.backlog/config.yml': config }, '.backlog'],
    [{ 'backlog/config.yml': config, '.backlog/config.yml': config }, 'backlog']
  ] as const) {
    const found = await locateBoard(await repo(files))
    assert.equal(found.kind === 'board' && found.folder, folder)
  }
})

test('calls a root backlog.config.yml unsupported, as 2.0.5 writes it for custom folders and root config', async () => {
  const custom = await repo({ 'backlog.config.yml': `${config}backlog_directory: "planning"\n`, 'planning/tasks/a.md': '' })
  assert.equal((await locateBoard(custom)).kind, 'unsupported')
  // The CLI reads the root file first, so a leftover backlog/ folder must not be shown.
  const both = await repo({ 'backlog.config.yml': config, 'backlog/config.yml': config })
  assert.equal((await locateBoard(both)).kind, 'unsupported')
})

test('finds no board without a config', async () => {
  assert.equal((await locateBoard(await repo({ 'backlog/notes.md': '' }))).kind, 'none')
})

test('reads a project from config and milestones, with default priorities and types', async () => {
  const root = await repo({ 'backlog/config.yml': config, 'backlog/milestones/m-0 - beta.md': '---\nid: m-0\ntitle: "Public beta"\n---\n' })
  assert.deepEqual(await readProject(root, 'backlog'), {
    key: null, name: 'Demo', path: root, statuses: ['To Do', 'In Review', 'Done'], priorities: ['High', 'Medium', 'Low'],
    types: ['bug', 'feature', 'enhancement', 'task', 'chore', 'docs', 'spike'], milestones: [{ id: 'm-0', title: 'Public beta' }]
  })
})

test('parses flow and block lists and refuses a config without statuses', async () => {
  assert.deepEqual(configList('statuses: ["To, Do", \'It\'\'s Done\'] # note', 'statuses'), ['To, Do', "It's Done"])
  assert.deepEqual(configList('statuses:\n  - To Do # comment\n  - "Done"\nlabels: []', 'statuses'), ['To Do', 'Done'])
  await assert.rejects(readProject(await repo({ 'backlog/config.yml': 'project_name: "Demo"\n' }), 'backlog'), /statuses/)
})

test('lists the ids that have a file in this checkout', async () => {
  const root = await repo({ 'backlog/tasks/task-1 - A.md': '', 'backlog/tasks/task-1.1.1 - B.md': '', 'backlog/tasks/task-2.md': '', 'backlog/tasks/notes.txt': '' })
  assert.deepEqual([...await taskFileIds(root, 'backlog')].sort(), ['task-1', 'task-1.1.1', 'task-2'])
  assert.deepEqual([...await taskFileIds(await repo({ 'backlog/config.yml': config }), 'backlog')], [])
})

test('opens only the one Markdown file of an id, inside the repository', async () => {
  const root = await repo({ 'backlog/tasks/task-1.1.1 - Deep.md': 'x', 'backlog/tasks/task-1 - Top.md': 'x', '.backlog/tasks/task-9 - Dot.md': 'x' })
  assert.equal(await taskFile(root, 'backlog', 'TASK-1.1.1'), join('backlog', 'tasks', 'task-1.1.1 - Deep.md'))
  assert.equal(await taskFile(root, '.backlog', 'TASK-9'), join('.backlog', 'tasks', 'task-9 - Dot.md'))
  await assert.rejects(taskFile(root, 'backlog', 'TASK-5'), /missing or ambiguous/)
  for (const id of ['../TASK-1', 'TASK-1\n', 'TASK-1;rm', 'TASK-1.']) await assert.rejects(taskFile(root, 'backlog', id), /Invalid task id/)
  const outside = await repo({ 'secret.md': 'x' })
  await symlink(join(outside, 'secret.md'), join(root, 'backlog/tasks/task-7 - Link.md'))
  await assert.rejects(taskFile(root, 'backlog', 'TASK-7'), /inside/)
})

test('reports config edits and layout changes, also after the folder is recreated', async () => {
  const root = await repo({ 'backlog/config.yml': config })
  const events: string[] = []
  const close = await watchBoard(root, await locateBoard(root), { onData: () => events.push('data'), onLayout: () => events.push('layout') }, 20)
  try {
    await writeFile(join(root, 'backlog/config.yml'), `${config}priorities: [Urgent]\n`)
    await until(() => events.includes('data'))
    assert.ok(!events.includes('layout'))
    await rename(join(root, 'backlog'), join(root, 'gone'))
    await until(() => events.includes('layout'))
  } finally { close() }
  // A watcher opened on the folder that is gone still notices the new one.
  const later: string[] = []
  const closeAgain = await watchBoard(root, await locateBoard(root), { onData: () => {}, onLayout: () => later.push('layout') }, 20)
  try {
    await mkdir(join(root, 'backlog'))
    // The folder is seen first, and its config arrives later.
    await delay(300)
    await writeFile(join(root, 'backlog/config.yml'), config)
    await until(() => later.length > 0)
  } finally { closeAgain() }
})

test('a folder that gets its config later counts as a layout change', async () => {
  const root = await repo({ 'backlog/notes.md': '' })
  let layouts = 0
  const close = await watchBoard(root, await locateBoard(root), { onData: () => {}, onLayout: () => layouts++ }, 20)
  try {
    await writeFile(join(root, 'backlog/config.yml'), config)
    await until(() => layouts > 0)
  } finally { close() }
})

// Every form below is one the 2.0.5 CLI reads.
test('keeps commas and brackets inside quoted list items', () => {
  for (const key of ['statuses', 'priorities', 'types']) {
    assert.deepEqual(configList(`${key}: ["To Do", "Blocked, external", "QA [ext]", 'It''s, done', "Done"]`, key), ['To Do', 'Blocked, external', 'QA [ext]', "It's, done", 'Done'])
  }
})

test('reads a flow list that continues over several lines, also one that starts below its key', () => {
  for (const text of [
    'statuses: ["To Do", "In Progress",\n  "Done"]\nlabels: []',
    'statuses: [\n  "To Do", # first [x]\n  In Progress,\n  "Done",\n]',
    'statuses:\n  [To Do,\n   In Progress, Done]',
    'statuses: ["To Do", "In Progress", "Done"] # [y]'
  ]) assert.deepEqual(configList(text, 'statuses'), ['To Do', 'In Progress', 'Done'], text)
  assert.throws(() => configList('statuses: ["To Do",\nlabels: x', 'statuses'), /statuses/)
})

test('reads a block list whose dashes sit at the indent of its key', () => {
  assert.deepEqual(configList('statuses:\n- To Do\n# note\n\n- "Done"\nlabels:\n- x', 'statuses'), ['To Do', 'Done'])
})

test('matches file names the CLI accepts, without taking another id for this one', async () => {
  const names = ['task-1-A.md', 'task-2_A.md', 'task-3 A.md', 'task-4A.md', 'task-5.A.md', 'task-6.md', 'task-10 - x.md', 'task-7.1-x.md']
  const root = await repo(Object.fromEntries(names.map(name => [`backlog/tasks/${name}`, ''])))
  assert.deepEqual([...await taskFileIds(root, 'backlog')].sort(), ['task-1', 'task-10', 'task-2', 'task-3', 'task-4', 'task-5', 'task-6', 'task-7.1'])
  for (const [id, name] of [['TASK-1', 'task-1-A.md'], ['TASK-2', 'task-2_A.md'], ['TASK-3', 'task-3 A.md'], ['TASK-4', 'task-4A.md'], ['TASK-5', 'task-5.A.md'], ['TASK-10', 'task-10 - x.md'], ['TASK-7.1', 'task-7.1-x.md']]) {
    assert.equal(await taskFile(root, 'backlog', id), join('backlog', 'tasks', name))
  }
  await assert.rejects(taskFile(root, 'backlog', 'TASK-7'), /missing or ambiguous/)
})

test('refuses a task folder that links outside the repository', async () => {
  const outside = await repo({ 'task-1 - x.md': 'x' })
  const root = await repo({ 'backlog/config.yml': config })
  await symlink(outside, join(root, 'backlog/tasks'))
  await assert.rejects(taskFile(root, 'backlog', 'TASK-1'), /task folder is not inside/)
})

test('takes a board for 2.x only with a top-level data version key', () => {
  for (const quote of ['', '"', "'"]) assert.equal(isUpgraded(`${config}${quote}backlog_data_version${quote}: 1\n`), true, quote)
  assert.equal(isUpgraded(`\uFEFFbacklog_data_version: 1\r\n${config}`), true)
  for (const text of [config, '', '# backlog_data_version: 1\n', 'nested:\n  backlog_data_version: 1\n', 'backlog_data_version_old: 1\n', `"backlog_data_version': 1\n`]) {
    assert.equal(isUpgraded(text), false, text)
  }
})
