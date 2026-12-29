import assert from 'node:assert/strict'
import { test } from 'node:test'
import { activeNames, ALL, commonStatuses, counterText, filterChoices, matchesFilters, matchesSearch, NO_FILTERS, NONE, resolveFilters, statusSections } from './filters.ts'
import type { Board, Project, Task } from './protocol.ts'

const project = (over: Partial<Project> = {}): Project => ({
  key: null, name: 'Demo', path: '/demo', statuses: ['To Do', 'In Review', 'Done'], priorities: ['High', 'Medium', 'Low'], types: ['bug', 'feature'],
  milestones: [{ id: 'm-0', title: 'Public beta' }], ...over
})
const task = (id: string, over: Partial<Task> = {}): Task => ({
  project: null, id, title: id, status: 'To Do', labels: [], milestone: null, priority: null, type: null, assignees: [],
  criteria: { done: 0, total: 0 }, isReady: false, archived: false, onOtherBranch: false, ...over
})
const board = (tasks: Task[], projects = [project()]): Board => ({ root: '/demo', projects, tasks })
const ids = (sections: ReturnType<typeof statusSections>) => sections.map(section => [section.status, section.tasks.map(item => item.id)])

test('lists configured statuses that have tasks, keeps the CLI order and hides the final status', () => {
  const sample = board([task('TASK-2', { status: 'In Review' }), task('TASK-3', { status: 'Done' }), task('TASK-1'), task('TASK-4'), task('TASK-5', { archived: true })])
  assert.deepEqual(ids(statusSections(sample, false)), [['To Do', ['TASK-1', 'TASK-4']], ['In Review', ['TASK-2']]])
  assert.deepEqual(ids(statusSections(sample, true)), [['To Do', ['TASK-1', 'TASK-4']], ['In Review', ['TASK-2']], ['Done', ['TASK-3']]])
})

test('still lists a task whose status is not configured', () => {
  assert.deepEqual(ids(statusSections(board([task('TASK-1', { status: 'Blocked' })]), false)), [['Blocked', ['TASK-1']]])
})

test('hides the final status of each project, not of the first one', () => {
  const projects = [project({ key: 'a' }), project({ key: 'b', statuses: ['To Do', 'Shipped'] })]
  const sample = board([task('TASK-1', { project: 'a', status: 'Done' }), task('TASK-1', { project: 'b', status: 'Shipped' }), task('TASK-2', { project: 'b', status: 'Done' })], projects)
  assert.deepEqual(statusSections(sample, false).flatMap(section => section.tasks.map(item => [item.project, item.status])), [['b', 'Done']])
})

test('counts the second-to-last status, or the configured one', () => {
  const sample = board([task('TASK-1', { status: 'In Review' }), task('TASK-2', { status: 'In Review', archived: true }), task('TASK-3')])
  assert.equal(counterText(sample, ''), '1 In Review')
  assert.equal(counterText(sample, 'To Do'), '1 To Do')
  assert.equal(counterText(board([], [project({ statuses: ['Only'] })]), ''), '0 Only')
})

test('offers only fields in use, in configured order, with milestone titles', () => {
  const tasks = [
    task('TASK-1', { priority: 'low', milestone: 'm-0', labels: ['b'], isReady: true }),
    task('TASK-2', { priority: 'high', labels: ['a'], assignees: ['@ana'] })
  ]
  const choices = filterChoices(board(tasks), tasks)
  assert.deepEqual(choices.fields.map(field => [field.field, field.options.map(option => option.label), field.hasNone]), [
    ['milestone', ['Public beta'], true], ['priority', ['High', 'Low'], false], ['label', ['a', 'b'], false], ['assignee', ['@ana'], true]
  ])
})

test('filters, forgets choices the board no longer offers and names the active ones', () => {
  const tasks = [task('TASK-1', { priority: 'high', milestone: 'm-0', isReady: true }), task('TASK-2', { labels: ['security'] })]
  const choices = filterChoices(board(tasks), tasks)
  const filters = resolveFilters({ ...NO_FILTERS, milestone: 'v:m-0', priority: 'v:high', label: NONE, type: 'v:gone', ready: true }, choices)
  assert.equal(filters.type, ALL)
  assert.deepEqual(tasks.filter(item => matchesFilters(item, filters)).map(item => item.id), ['TASK-1'])
  assert.deepEqual(activeNames(filters, choices), ['Public beta', 'High', 'No label', 'Ready'])
  assert.deepEqual(activeNames(NO_FILTERS, choices), [])
})

test('searches id, title and labels, ignoring case and outer spaces', () => {
  const item = task('TASK-12', { title: 'Add rate limit', labels: ['security'] })
  for (const query of [' task-12 ', 'RATE', 'Secur', '']) assert.ok(matchesSearch(item, query), query)
  assert.ok(!matchesSearch(item, 'absent'))
})

test('takes a status that differs only in case as the configured one, also for the counter and hidden Done', () => {
  const sample = board([task('TASK-1', { status: 'to do' }), task('TASK-2'), task('TASK-3', { status: 'DONE' }), task('TASK-4', { status: 'in review' })])
  assert.deepEqual(ids(statusSections(sample, false)), [['To Do', ['TASK-1', 'TASK-2']], ['In Review', ['TASK-4']]])
  assert.deepEqual(ids(statusSections(sample, true)).at(-1), ['Done', ['TASK-3']])
  assert.equal(counterText(sample, ''), '1 In Review')
  assert.equal(counterText(sample, 'TO DO'), '2 TO DO')
})

test('counts a workspace without the projects that cannot be read', () => {
  const projects = [project({ key: 'a' }), project({ key: 'b', statuses: [], error: 'It needs an upgrade.' })]
  assert.equal(counterText(board([task('TASK-1', { project: 'a', status: 'In Review' })], projects), ''), '1 In Review')
})

test('keeps milestones of the same id apart by project, and names the project when asked', () => {
  const projects = [project({ key: 'a', name: 'flower-shop' }), project({ key: 'b', name: 'book-shop', milestones: [{ id: 'm-0', title: 'Spring' }] })]
  const tasks = [task('TASK-1', { project: 'a', milestone: 'm-0' }), task('TASK-1', { project: 'b', milestone: 'm-0' })]
  const choices = filterChoices(board(tasks, projects), tasks, true)
  assert.deepEqual(choices.fields[0]!.options, [{ value: 'v:a/m-0', label: 'flower-shop: Public beta' }, { value: 'v:b/m-0', label: 'book-shop: Spring' }])
  assert.deepEqual(tasks.filter(item => matchesFilters(item, { ...NO_FILTERS, milestone: 'v:b/m-0' })).map(item => item.project), ['b'])
  assert.deepEqual(filterChoices(board([tasks[1]!], [projects[1]!]), [tasks[1]!]).fields[0]!.options, [{ value: 'v:b/m-0', label: 'Spring' }])
})

test('offers only the statuses that every project of the chosen tasks has, ignoring case', () => {
  const projects = [project({ key: 'a', statuses: ['To Do', 'Doing', 'Done'] }), project({ key: 'b', statuses: ['to do', 'Review', 'DONE'] }), project({ key: 'c', statuses: ['Open'] })]
  const [a, b, c] = ['a', 'b', 'c'].map(key => task('TASK-1', { project: key })) as [Task, Task, Task]
  const on = board([a, b, c], projects)
  assert.deepEqual(commonStatuses(on, [a]), ['To Do', 'Doing', 'Done'])
  assert.deepEqual(commonStatuses(on, [a, b, a]), ['To Do', 'Done'])
  assert.deepEqual(commonStatuses(on, [a, c]), [])
  assert.deepEqual(commonStatuses(on, []), [])
})
