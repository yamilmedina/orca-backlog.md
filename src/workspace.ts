// What only a Backlog.md workspace needs: its folder, its projects and which Orca repository is which.
import { readFile } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { isUpgraded, locateBoard, readProject } from './board.ts'
import type { ListedProject } from './cli.ts'
import type { Project } from './protocol.ts'

/** A key goes into a command line, so only a slug, or `.` for the workspace root. */
export const isProjectKey = (key: string) => key === '.' || /^[A-Za-z0-9_][A-Za-z0-9._-]*$/.test(key)

/** The Workspace folder setting as a path. Null when it is empty. */
export function workspaceFolder(setting: string, home: string): string | null {
  const value = setting.trim()
  if (!value) return null
  if (value.startsWith('~/')) return resolve(home, value.slice(2))
  if (!isAbsolute(value)) throw new Error('The Workspace folder setting must be an absolute path or start with ~/.')
  return resolve(value)
}

export const contains = (folder: string, path: string) => {
  const rest = relative(folder, path)
  return rest !== '..' && !rest.startsWith(`..${sep}`) && !isAbsolute(rest)
}

type Named = { key: string | null; name: string; path: string }
const namesOf = (project: Named) => [project.key, project.name].filter(name => name !== null)
const sameName = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()

/** The project that matches the focused folder. Paths must be canonical. */
export function focusedProject(projects: Named[], focused: { path: string; orca?: { path: string; name: string } }): string | null {
  // The root holds every other project, so its path says nothing.
  const deepest = (path: string) => projects.filter(project => project.key !== '.' && contains(project.path, path))
    .sort((a, b) => b.path.length - a.path.length)[0]
  const { orca } = focused
  const found = deepest(focused.path) ?? (orca && (deepest(orca.path) ??
    projects.find(project => project.key !== null && sameName(project.key, orca.name)) ??
    projects.find(project => sameName(project.name, orca.name))))
  return found?.key ?? null
}

/** The Orca project of a workspace project: the one in the same folder, else the one of the same name. */
export function orcaFor<T extends { name: string; path: string }>(project: Named, orca: T[]): { found: T } | { missing: true } | { ambiguous: string } {
  const here = orca.filter(item => item.path === project.path)
  const matches = here.length ? here : orca.filter(item => namesOf(project).some(name => sameName(name, item.name)))
  if (matches.length === 1) return { found: matches[0]! }
  return matches.length ? { ambiguous: namesOf(project).find(name => sameName(name, matches[0]!.name)) ?? matches[0]!.name } : { missing: true }
}

/** The listed projects with what their own configs say. A half-written config keeps the last good read. */
export function readProjects(listed: ListedProject[], previous: Project[]): Promise<Project[]> {
  return Promise.all(listed.map(async ({ id: key, name, path, error }): Promise<Project> => {
    const unreadable = (why: string): Project => ({ key, name, path, statuses: [], priorities: [], types: [], milestones: [], error: why })
    if (error !== undefined) return unreadable(error.startsWith('ENOENT') ? 'Its folder is missing.' : error)
    const location = await locateBoard(path)
    if (location.kind !== 'board') return unreadable('It has no board in backlog/ or .backlog/.')
    try {
      // The CLI would convert a board without the key when asked about this project alone.
      if (!isUpgraded(await readFile(join(path, location.folder, 'config.yml'), 'utf8'))) return unreadable('It needs an upgrade.')
      const project = await readProject(path, location.folder)
      return { ...project, key, name: name || basename(path) }
    } catch {
      return previous.find(item => item.key === key && !item.error) ?? unreadable('Its config.yml could not be read.')
    }
  }))
}
