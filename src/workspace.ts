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

type Named = { key: string | null; name: string; path: string; folders?: string[] }
const sameName = (a: string | null, b: string) => a?.toLowerCase() === b.toLowerCase()

/** The project whose folder is the closest one around `path`. */
const closest = <T extends { path: string }>(projects: T[], path: string): T | undefined =>
  projects.filter(project => contains(project.path, path)).sort((a, b) => b.path.length - a.path.length)[0]

/** The project that matches the focused folder. Paths must be canonical. */
export function focusedProject(projects: Named[], focused: { path: string; orca?: { path: string; name: string } }): string | null {
  // The root holds every other project, so it is never chosen.
  const own = projects.filter(project => project.key !== '.')
  const { orca } = focused
  const found = closest(own, focused.path) ?? (orca && (closest(own, orca.path) ??
    own.find(project => sameName(project.key, orca.name)) ??
    own.find(project => sameName(project.name, orca.name))))
  return found?.key ?? null
}

type Space = { root: string; projects: Named[] }

// The repositories a project would take: the ones in its folder, else by key, else by name.
function candidates<T extends { name: string; path: string }>(project: Named, orca: T[], space: Space): T[] {
  const here = orca.filter(item => item.path === project.path)
  if (here.length) return here
  // By name, a repository inside another project's folder, or the workspace folder itself, is never this one's.
  const folders = space.projects.filter(other => other.key !== '.').flatMap(other => (other.folders ?? [other.path]).map(path => ({ key: other.key, path })))
  const free = orca.filter(item => item.path !== space.root && (closest(folders, item.path)?.key ?? project.key) === project.key)
  const byKey = free.filter(item => sameName(project.key, item.name))
  return byKey.length ? byKey : free.filter(item => sameName(project.name, item.name))
}

/** The Orca project of a workspace project. */
export function orcaFor<T extends { name: string; path: string }>(project: Named, orca: T[], space: Space): { found: T } | { missing: true } | { ambiguous: string } | { shared: string } {
  const [found, ...more] = candidates(project, orca, space)
  if (!found) return { missing: true }
  if (more.length) return { ambiguous: [project.key, project.name].find(name => sameName(name, found.name)) ?? found.name }
  if (found.path === project.path) return { found }
  // Of two projects that reach one repository by name, only the one whose key matches gets it.
  const rivals = space.projects.filter(other => other.key !== project.key && candidates(other, orca, space).includes(found))
  const keyed = (item: Named) => sameName(item.key, found.name)
  return rivals.length && (!keyed(project) || rivals.some(keyed)) ? { shared: found.name } : { found }
}

/** The listed projects with what their own configs say. A half-written config keeps the last good read. */
export function readProjects(listed: ListedProject[], previous: Project[]): Promise<Project[]> {
  // The CLI lists both folders of a repeated key, and a key is all a task says about its project.
  const unique = listed.filter((item, index) => listed.findIndex(other => other.id === item.id) === index)
  return Promise.all(unique.map(async ({ id: key, name, path, error }): Promise<Project> => {
    const unreadable = (why: string): Project => ({ key, name, path, statuses: [], priorities: [], types: [], milestones: [], error: why })
    const folders = listed.filter(item => item.id === key).map(item => item.path)
    if (folders.length > 1) return { ...unreadable('Two projects use this key. Rename one of the folders.'), name: key, folders }
    if (error !== undefined) return unreadable(error.startsWith('ENOENT') ? 'Its folder is missing.' : error)
    const location = await locateBoard(path)
    if (location.kind !== 'board') return unreadable('It has no board in backlog/ or .backlog/.')
    try {
      // The CLI would convert a board without the key when asked about this project alone.
      if (!isUpgraded(await readFile(join(path, location.folder, 'config.yml'), 'utf8'))) return unreadable('It needs an upgrade.')
      const project = await readProject(path, location.folder)
      return { ...project, key, name: name || basename(path) }
    } catch {
      return previous.find(item => item.key === key && item.path === path && !item.error) ?? unreadable('Its config.yml could not be read.')
    }
  }))
}
