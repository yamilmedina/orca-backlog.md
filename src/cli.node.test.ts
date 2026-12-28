import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { JsonValues, parseTaskList, resolveBacklog, SchemaError, type Discovery } from './cli.ts'

const recorded = (name: string): unknown => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8'))

test('reads a recorded 2.1.1 task list into tasks', () => {
  const tasks = parseTaskList(recorded('list-2.1.1.json'))
  assert.deepEqual(tasks.map(task => task.id), ['TASK-1', 'TASK-2', 'TASK-3', 'TASK-1.1', 'TASK-1.1.1', 'TASK-4', 'TASK-5', 'TASK-6'])
  assert.deepEqual(tasks[0], {
    id: 'TASK-1', title: 'Add login rate limit', status: 'To Do', labels: ['security'], milestone: 'm-0', priority: 'high',
    type: 'feature', assignees: ['@ana'], criteria: { done: 0, total: 3 }, isReady: true, archived: false
  })
  assert.deepEqual(tasks[2].criteria, { done: 1, total: 2 })
})

test('says that the CLI is too old for schema 1, as 1.57.4 records it, and schema 2', () => {
  for (const value of [recorded('list-1.57.4.json'), { schemaVersion: 2, kind: 'task-list', tasks: [] }]) {
    assert.throws(() => parseTaskList(value), (error: unknown) => error instanceof SchemaError && error.state === 'old-version')
  }
})

test('names any other schema', () => {
  for (const schemaVersion of [4, '3', undefined]) {
    assert.throws(() => parseTaskList({ schemaVersion, kind: 'task-list', tasks: [] }), (error: unknown) =>
      error instanceof SchemaError && error.state === 'schema-error' && error.message.includes(`schemaVersion ${String(schemaVersion)}, expected 3`))
  }
})

test('refuses a response that is not a task list', () => {
  for (const value of [{ schemaVersion: 3, kind: 'task-view' }, { schemaVersion: 3, kind: 'task-list', tasks: [{ id: 'TASK-1' }] }, null]) {
    assert.throws(() => parseTaskList(value))
  }
})

test('drops optional fields of the wrong type', () => {
  const [task] = parseTaskList({ schemaVersion: 3, kind: 'task-list', tasks: [{ id: 'TASK-1', title: 'A', status: 'To Do', labels: [], priority: 3, assignees: ['@a', 1], milestone: {} }] })
  assert.deepEqual(task, { id: 'TASK-1', title: 'A', status: 'To Do', labels: [], milestone: null, priority: null, type: null, assignees: ['@a'], criteria: { done: 0, total: 0 }, isReady: false, archived: false })
})

test('frames JSON values across arbitrary chunks', () => {
  const stream = new JsonValues()
  const values: unknown[] = []
  for (const char of '  {"a":"} \\" ["}\n{"b":[1,2]} ') values.push(...stream.push(char))
  assert.deepEqual(values, [{ a: '} " [' }, { b: [1, 2] }])
})

test('finds the CLI in order and never puts the setting into shell text', async () => {
  const candidates = ['/configured/backlog', '/opt/homebrew/bin/backlog', '/usr/local/bin/backlog', '/home/test/.bun/bin/backlog', '/npm/bin/backlog', '/login/backlog']
  for (const [winner, expected] of candidates.entries()) {
    const calls: [string, string[]][] = []
    const io: Discovery = {
      home: '/home/test', shell: '/bin/zsh',
      executable: async path => path === expected,
      lookup: async (file, args) => { calls.push([file, args]); return file === 'npm' ? '/npm' : '/login/backlog' }
    }
    assert.equal(await resolveBacklog(candidates[0], io), expected)
    assert.deepEqual(calls, winner < 4 ? [] : winner === 4 ? [['npm', ['prefix', '-g']]] :
      [['npm', ['prefix', '-g']], ['/bin/zsh', ['-lc', 'command -v backlog']]])
  }
  const commands: string[][] = []
  assert.equal(await resolveBacklog('$(touch /tmp/untrusted)', {
    home: '/missing', shell: '/bin/zsh', executable: async () => false,
    lookup: async (_file, args) => { commands.push(args); throw new Error('missing') }
  }), null)
  assert.deepEqual(commands, [['prefix', '-g'], ['-lc', 'command -v backlog']])
})
