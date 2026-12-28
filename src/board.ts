// What the CLI's task list does not carry: where the board is, its config, milestones and files.
import { watch, type FSWatcher } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, sep } from 'node:path'
import type { Project } from './protocol.ts'

const TASK_ID = /^[A-Za-z]+-\d+(\.\d+)*$/
export const isTaskId = (id: unknown): id is string => typeof id === 'string' && TASK_ID.test(id)

const DEFAULT_PRIORITIES = ['High', 'Medium', 'Low']
const DEFAULT_TYPES = ['bug', 'feature', 'enhancement', 'task', 'chore', 'docs', 'spike']
// In the order the CLI prefers them.
const FOLDERS = ['backlog', '.backlog']
const ROOT_CONFIG = 'backlog.config.yml'
const MAX_MILESTONE_BYTES = 64 * 1024

/** `stamp` changes when a board appears, disappears or is replaced by another one. */
export type BoardLocation = { stamp: string } & (
  | { kind: 'board'; folder: string }
  | { kind: 'unsupported' }
  | { kind: 'none' })

const exists = (path: string) => stat(path).then(() => true, () => false)

export async function locateBoard(root: string): Promise<BoardLocation> {
  // The CLI reads this file before any folder. It is how custom folders and root config are stored.
  if (await exists(join(root, ROOT_CONFIG))) return { kind: 'unsupported', stamp: 'unsupported' }
  for (const folder of FOLDERS) {
    if (!await exists(join(root, folder, 'config.yml'))) continue
    // The folder can be deleted between the two reads.
    const info = await stat(join(root, folder)).catch(() => null)
    if (info) return { kind: 'board', folder, stamp: `${folder}:${info.ino}:${info.birthtimeMs}` }
  }
  return { kind: 'none', stamp: 'none' }
}

// Supported YAML subset: a top-level key with a single-line flow sequence or an indented block
// sequence of plain, single-quoted or JSON-compatible double-quoted strings. Scalars are parsed
// one by one so commas and quotes inside names stay intact.
function yamlScalar(text: string): string {
  const value = text.trim()
  const quoted = value.startsWith('"') ? value.match(/^"(?:\\.|[^"\\])*"/) : value.startsWith("'") ? value.match(/^'(?:''|[^'])*'/) : undefined
  if (quoted === undefined) return value.replace(/\s+#.*$/, '').trim()
  // Only a comment may follow the closing quote.
  if (!quoted || !/^\s*(#.*)?$/.test(value.slice(quoted[0].length))) throw new Error('Invalid quoted value.')
  return value.startsWith('"') ? JSON.parse(quoted[0]) : quoted[0].slice(1, -1).replace(/''/g, "'")
}

// The items of `[...]`, which may run over several lines and hold comments. Undefined if it never closes.
function flowItems(text: string): string[] | undefined {
  const items: string[] = []
  let item = ''
  let quote = ''
  for (let i = text.indexOf('[') + 1; i < text.length; i++) {
    const c = text[i]
    if (quote) {
      item += c
      // `\"` in double quotes and `''` in single quotes do not end the string.
      if ((quote === '"' && c === '\\') || (quote === "'" && c === "'" && text[i + 1] === "'")) item += text[++i]
      else if (c === quote) quote = ''
    } else if (c === '#' && /\s/.test(text[i - 1])) {
      while (i < text.length && text[i] !== '\n') i++
      item += ' '
    } else if (c === ',' || c === ']') {
      items.push(item.trim())
      item = ''
      // A trailing comma leaves an empty last item.
      if (c === ']') return items.at(-1) ? items : items.slice(0, -1)
    } else {
      if ((c === '"' || c === "'") && !item.trim()) quote = c
      item += c === '\n' || c === '\r' ? ' ' : c
    }
  }
}

// Returns undefined when the key is absent and throws when its list is malformed.
export function configList(config: string, key: string): string[] | undefined {
  const lines = config.split(/\r?\n/)
  const index = lines.findIndex(line => new RegExp(`^${key}\\s*:`).test(line))
  if (index < 0) return undefined
  const below = lines.slice(index + 1)
  // The value starts on the key's line or below it.
  const value = [lines[index].slice(lines[index].indexOf(':') + 1), ...below]
  const meaningful = (line: string) => line.trim() !== '' && !line.trim().startsWith('#')
  let result: string[]
  if (value.find(meaningful)?.trim().startsWith('[')) {
    const items = flowItems(value.join('\n'))
    if (!items) throw new Error(`Invalid Backlog ${key}.`)
    result = items.map(item => item && yamlScalar(item))
  } else {
    result = []
    for (const line of below.filter(meaningful)) {
      // Dashes may sit at the key's own indent.
      const match = line.match(/^\s*-(?:\s+(.*))?$/)
      if (!match) break
      result.push(yamlScalar(match[1] ?? ''))
    }
  }
  if (result.some(item => !item)) throw new Error(`Invalid Backlog ${key}.`)
  return result
}

const inside = (root: string, path: string) => {
  const remainder = relative(root, path)
  return remainder !== '' && remainder !== '..' && !remainder.startsWith(`..${sep}`) && !isAbsolute(remainder)
}

async function readMilestones(folder: string): Promise<Project['milestones']> {
  let root: string
  let names: string[]
  try {
    root = await realpath(join(folder, 'milestones'))
    // A milestones folder that links outside the board is not read.
    if (!inside(await realpath(folder), root)) return []
    names = (await readdir(root)).filter(name => name.toLowerCase().endsWith('.md')).sort()
  } catch { return [] }
  const found = new Map<string, string>()
  for (const name of names) {
    try {
      const path = await realpath(join(root, name))
      const info = await stat(path)
      if (!inside(root, path) || !info.isFile() || info.size > MAX_MILESTONE_BYTES) continue
      const lines = (await readFile(path, 'utf8')).split(/\r?\n/)
      if (lines[0]?.trim() !== '---') continue
      const end = lines.indexOf('---', 1)
      const front = lines.slice(1, end < 0 ? undefined : end)
      const field = (key: string) => {
        const line = front.find(item => item.startsWith(`${key}:`))
        return line ? yamlScalar(line.slice(key.length + 1)) : ''
      }
      const id = field('id')
      if (id && !found.has(id)) found.set(id, field('title') || id)
    } catch { /* A file that cannot be read or parsed only loses its title. */ }
  }
  return [...found].map(([id, title]) => ({ id, title }))
}

// Any 2.x CLI converts a board without this key on its first read, so none may be started on one.
export const isUpgraded = (config: string) => /^\uFEFF?(["']?)backlog_data_version\1\s*:/m.test(config)

// Throws when config.yml is unreadable or malformed, so a half-edited file is never published.
export async function readProject(root: string, folder: string): Promise<Project> {
  const config = await readFile(join(root, folder, 'config.yml'), 'utf8')
  const statuses = configList(config, 'statuses')
  if (!statuses?.length) throw new Error('Backlog config has no statuses.')
  const list = (key: string, fallback: string[]) => { const value = configList(config, key); return value?.length ? value : fallback }
  const name = config.match(/^project_name\s*:\s*(.+)$/m)?.[1]
  return {
    key: null,
    name: (name && yamlScalar(name)) || basename(root),
    path: root,
    statuses,
    priorities: list('priorities', DEFAULT_PRIORITIES),
    types: list('types', DEFAULT_TYPES),
    milestones: await readMilestones(join(root, folder))
  }
}

// The lower-case id a file name stands for. The CLI accepts any suffix after it, such as `task-1-A.md`.
const fileId = (name: string) => name.toLowerCase().match(/^([a-z]+-\d+(?:\.\d+)*).*\.md$/)?.[1]

/** Lower-case ids that have a task file in this checkout. */
export async function taskFileIds(root: string, folder: string): Promise<Set<string>> {
  const names = await readdir(join(root, folder, 'tasks')).catch(() => [])
  return new Set(names.map(fileId).filter(id => id !== undefined))
}

/** The task's file relative to `root`. Resolved on press: filenames are data and symlinks may leave the repository. */
export async function taskFile(root: string, folder: string, id: string): Promise<string> {
  if (!isTaskId(id)) throw new Error('Invalid task id.')
  const canonical = await realpath(root)
  const directory = await realpath(join(canonical, folder, 'tasks'))
  if (!inside(canonical, directory)) throw new Error('The task folder is not inside the repository.')
  const wanted = id.toLowerCase()
  const matches = (await readdir(directory)).filter(name => fileId(name) === wanted)
  if (matches.length !== 1) throw new Error('Task Markdown file is missing or ambiguous.')
  const path = await realpath(join(directory, matches[0]))
  if (!inside(canonical, path) || !path.toLowerCase().endsWith('.md') || !(await stat(path)).isFile()) {
    throw new Error('The task file must be a Markdown file inside the repository.')
  }
  // editor.open accepts a workspace-relative path, after canonical containment checks.
  return relative(canonical, path)
}

/**
 * Watches folders, not files: editors replace files, and `milestones` may appear later. `onLayout`
 * means `location` is stale and the board must be located again; `onData` that config or
 * milestones may have changed. Returns a function that stops everything.
 */
export async function watchBoard(root: string, location: BoardLocation, handlers: { onData(): void; onLayout(): void }, delayMs = 150): Promise<() => void> {
  let closed = false
  let timer: ReturnType<typeof setTimeout> | undefined
  // One watcher per folder, opened when the folder exists.
  const watchers = new Map<string, FSWatcher>()
  const drop = (path: string) => { watchers.get(path)?.close(); watchers.delete(path) }
  const close = () => {
    closed = true
    clearTimeout(timer)
    for (const path of [...watchers.keys()]) drop(path)
  }
  const schedule = () => {
    if (closed) return
    clearTimeout(timer)
    timer = setTimeout(() => void check(), delayMs)
  }
  const open = (path: string, onEvent: (name: string | null, event: string) => void) => {
    if (closed || watchers.has(path)) return
    try {
      const watcher = watch(path, (event, name) => onEvent(name === null ? null : String(name), event))
      watcher.on('error', () => { drop(path); schedule() })
      watchers.set(path, watcher)
    } catch { /* The folder does not exist yet. */ }
  }
  // A replaced folder leaves its old watcher pointing at nothing, so a rename drops it.
  const arm = () => {
    open(root, (name, event) => {
      if (name !== null && !FOLDERS.includes(name) && name !== ROOT_CONFIG) return
      if (event === 'rename' && name !== null) drop(join(root, name))
      schedule()
    })
    for (const folder of FOLDERS) {
      const milestones = join(root, folder, 'milestones')
      open(join(root, folder), (name, event) => {
        if (event === 'rename' && name === 'milestones') drop(milestones)
        if (name === null || name === 'config.yml' || name === 'milestones' || name === folder) schedule()
      })
      open(milestones, schedule)
    }
  }
  const check = async () => {
    const now = await locateBoard(root)
    if (closed) return
    if (now.stamp !== location.stamp) {
      close()
      handlers.onLayout()
      return
    }
    arm()
    handlers.onData()
  }
  arm()
  // Catches a change made between locating the board and watching it.
  schedule()
  return close
}
