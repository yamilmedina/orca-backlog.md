// The only module that knows the CLI: where it is, how to run it and what its JSON looks like.
import { execFile } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import type { Problem, Task } from './protocol.ts'

const WATCH_ARGS = ['task', 'list', '--json', '--watch']
const MAX_BUFFER = 16 * 1024 * 1024

/** A task as the CLI reports it, before the board adds where it lives. */
export type ListedTask = Omit<Task, 'project' | 'onOtherBranch'>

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
    super(version === 1
      ? 'Backlog.md 2.x is needed. This CLI prints the 1.x format. Upgrade it, or set backlogPath to a 2.x executable.'
      : `Unsupported Backlog.md response: schemaVersion ${String(version)}, expected 2.`)
    this.state = version === 1 ? 'old-version' : 'schema-error'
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
    milestone: text(value.milestone),
    priority: text(value.priority),
    type: text(value.type),
    assignees: Array.isArray(assignees) ? assignees.filter((item): item is string => typeof item === 'string') : [],
    criteria: { done: count(value.acceptanceCriteriaCompleted), total: count(value.acceptanceCriteriaCount) },
    isReady: value.isReady === true,
    archived: value.archived === true
  }
}

export function parseTaskList(value: unknown): ListedTask[] {
  if (!isObject(value)) throw new Error('Expected a Backlog task-list response.')
  if (value.schemaVersion !== 2) throw new SchemaError(value.schemaVersion)
  if (value.kind !== 'task-list' || !Array.isArray(value.tasks)) throw new Error('Expected a Backlog task-list response.')
  return value.tasks.map(parseTask)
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
