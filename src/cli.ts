// The only module that knows the CLI: where it is, how to run it and what its JSON looks like.
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Problem, Task } from './protocol.ts'

const WATCH_ARGS = ['task', 'list', '--json', '--watch']
// Orca stops waiting for an answer after about 30 seconds.
const EDIT_TIMEOUT_MS = 20_000
const MAX_BUFFER = 16 * 1024 * 1024

/** A task as the CLI reports it, before the board adds where it lives. */
export type ListedTask = Omit<Task, 'project' | 'onOtherBranch'> & { project?: string }

/** A project of a workspace, as `workspace list` reports it. `id` is its `--project` key. */
export type ListedProject = { id: string; name: string; path: string; error?: string }

// Injectable discovery boundaries keep tests independent of the user's installed CLIs.
export type Discovery = {
  home: string
  shell: string
  executable(path: string): Promise<boolean>
  lookup(file: string, args: string[]): Promise<string>
}
export const systemDiscovery: Discovery = {
  home: homedir(),
  shell: process.env.SHELL || '/bin/zsh',
  async executable(path) {
    try {
      await access(path, constants.X_OK)
      return (await stat(path)).isFile()
    } catch { return false }
  },
  lookup(file, args) {
    return new Promise((resolve, reject) => {
      execFile(file, args, { timeout: 5000, maxBuffer: 64 * 1024 }, (error, stdout) => {
        if (error) reject(error)
        else resolve(stdout.trim())
      })
    })
  }
}

export async function resolveBacklog(setting: string, io: Discovery = systemDiscovery): Promise<string | null> {
  const candidates = [setting.trim(), '/opt/homebrew/bin/backlog', '/usr/local/bin/backlog', join(io.home, '.bun/bin/backlog')]
  for (const path of candidates) {
    if (path && isAbsolute(path) && await io.executable(path)) return path
  }
  try {
    const prefix = await io.lookup('npm', ['prefix', '-g'])
    if (isAbsolute(prefix)) {
      const path = join(prefix, 'bin/backlog')
      if (await io.executable(path)) return path
    }
  } catch { /* Finder may not provide npm on PATH. Continue to the login shell. */ }
  try {
    // The command is constant: neither settings nor task text enters shell code.
    const path = await io.lookup(io.shell, ['-lc', 'command -v backlog'])
    if (isAbsolute(path) && await io.executable(path)) return path
  } catch { /* A missing or failing login shell means discovery is exhausted. */ }
  return null
}

// Watch output is a stream of JSON objects, which may span or share lines and chunks.
export class JsonValues {
  private buffer = ''
  private offset = 0
  private depth = 0
  private quoted = false
  private escaped = false
  push(chunk: string): unknown[] {
    this.buffer += chunk
    if (this.buffer.length > MAX_BUFFER) throw new Error('Backlog JSON response exceeds 16 MiB.')
    const values: unknown[] = []
    for (; this.offset < this.buffer.length; this.offset++) {
      const c = this.buffer[this.offset]
      if (this.depth === 0 && /\s/.test(c)) continue
      if (this.depth === 0 && c !== '{') throw new Error('Expected a Backlog JSON object.')
      if (this.quoted) {
        if (this.escaped) this.escaped = false
        else if (c === '\\') this.escaped = true
        else if (c === '"') this.quoted = false
      } else if (c === '"') this.quoted = true
      else if (c === '{' || c === '[') this.depth++
      else if (c === '}' || c === ']') this.depth--
      if (this.depth === 0) {
        values.push(JSON.parse(this.buffer.slice(0, this.offset + 1)))
        this.buffer = this.buffer.slice(this.offset + 1)
        this.offset = -1
      }
    }
    return values
  }
}

export class SchemaError extends Error {
  readonly state: Extract<Problem, 'old-version' | 'schema-error'>
  constructor(version: unknown) {
    // 1.x prints schema 1 and 2.0 prints schema 2.
    const old = version === 1 || version === 2
    super(old ? 'Update it:' : `Unsupported Backlog.md response: schemaVersion ${String(version)}, expected 3.`)
    this.state = old ? 'old-version' : 'schema-error'
  }
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === 'string')
const text = (value: unknown) => typeof value === 'string' && value ? value : null
const count = (value: unknown) => typeof value === 'number' && value > 0 ? value : 0

function parseTask(value: unknown): ListedTask {
  if (!isObject(value)) throw new Error('Invalid Backlog task list.')
  const { id, title, status, labels, assignees } = value
  if (typeof id !== 'string' || typeof title !== 'string' || typeof status !== 'string' || !isStringList(labels)) {
    throw new Error('Invalid Backlog task list.')
  }
  // Optional fields may be missing or of another type: keep what is valid.
  return {
    id, title, status, labels,
    // Only a workspace list has one.
    ...(typeof value.project === 'string' ? { project: value.project } : {}),
    milestone: text(value.milestone),
    priority: text(value.priority),
    type: text(value.type),
    assignees: Array.isArray(assignees) ? assignees.filter((item): item is string => typeof item === 'string') : [],
    criteria: { done: count(value.acceptanceCriteriaCompleted), total: count(value.acceptanceCriteriaCount) },
    isReady: value.isReady === true,
    archived: value.archived === true
  }
}

function parseResponse(value: unknown, kind: string, field: string): unknown[] {
  const fail = () => new Error(`Expected a Backlog ${kind} response.`)
  if (!isObject(value)) throw fail()
  if (value.schemaVersion !== 3) throw new SchemaError(value.schemaVersion)
  const list = value[field]
  if (value.kind !== kind || !Array.isArray(list)) throw fail()
  return list
}

export const parseTaskList = (value: unknown): ListedTask[] => parseResponse(value, 'task-list', 'tasks').map(parseTask)

export function parseWorkspaceList(value: unknown): ListedProject[] {
  return parseResponse(value, 'workspace-list', 'projects').map(item => {
    if (!isObject(item) || typeof item.id !== 'string' || typeof item.path !== 'string') throw new Error('Invalid Backlog workspace list.')
    return { id: item.id, name: text(item.name) ?? item.id, path: item.path, ...(typeof item.error === 'string' ? { error: item.error } : {}) }
  })
}

export function listProjects(binary: string, root: string): Promise<ListedProject[]> {
  return new Promise((resolve, reject) => {
    execFile(binary, ['workspace', 'list', '--json'], { cwd: root, timeout: 10_000, maxBuffer: MAX_BUFFER }, (error, stdout) => {
      try {
        if (error) throw error
        resolve(parseWorkspaceList(JSON.parse(stdout)))
      } catch (failure) { reject(failure) }
    })
  })
}

/**
 * Sets one task's status, in `root`. The caller has checked all three values against its board. Each
 * is one argument of its own, and `=` keeps a value that starts with a dash from being an option.
 */
export function editStatus(binary: string, root: string, task: { project: string | null; id: string }, status: string): Promise<void> {
  const args = [...(task.project === null ? [] : [`--project=${task.project}`]), 'task', 'edit', task.id, `--status=${status}`]
  return new Promise((resolve, reject) => {
    execFile(binary, args, { cwd: root, timeout: EDIT_TIMEOUT_MS }, (error, _stdout, stderr) => {
      if (!error) return resolve()
      // The CLI goes on to suggest its own flags, --force among them, which the panel does not have.
      if (/^Unchecked /m.test(stderr)) return reject(new Error('It still has open checks. Finish them first.'))
      reject(new Error(stderr.replace(/^No changes were applied\.$/m, '').trim() || `Could not run Backlog CLI: ${error.message}`))
    })
  })
}

/**
 * Runs `task list --json --watch` in `root`. Calls `onTasks` for every list and `onError` once, after
 * which the process is stopped. The returned function stops it and resolves when it has exited.
 */
export function watchTasks(binary: string, root: string, handlers: {
  onTasks(tasks: ListedTask[]): void
  onError(error: Error): void
}): () => Promise<void> {
  const stream = new JsonValues()
  let stderr = ''
  let done = false
  // No callback: watch output is streamed, never buffered by execFile.
  const child = execFile(binary, WATCH_ARGS, { cwd: root })
  const fail = (error: Error) => {
    if (done) return
    done = true
    child.kill('SIGTERM')
    handlers.onError(error)
  }
  child.stdout?.setEncoding('utf8')
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => { stderr = (stderr + chunk).slice(-4096) })
  child.stdout?.on('data', (chunk: string) => {
    if (done) return
    try {
      for (const value of stream.push(chunk)) {
        const tasks = parseTaskList(value)
        if (!done) handlers.onTasks(tasks)
      }
    } catch (error) { fail(error instanceof Error ? error : new Error(String(error))) }
  })
  child.on('error', error => fail(new Error(`Could not run Backlog CLI: ${error.message}`)))
  child.on('close', (code, signal) => fail(new Error(`Backlog CLI watch stopped (${signal || code}).${stderr ? ` ${stderr.trim()}` : ''}`)))
  return () => new Promise<void>(resolve => {
    done = true
    if (child.pid === undefined || child.exitCode !== null || child.signalCode !== null) return resolve()
    const timer = setTimeout(() => child.kill('SIGKILL'), 500)
    child.once('close', () => { clearTimeout(timer); resolve() })
    child.kill('SIGTERM')
  })
}
