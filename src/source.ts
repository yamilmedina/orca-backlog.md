// Turns one board, of a repository or a workspace, into Board snapshots: the CLI's tasks plus what only the folders know.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isUpgraded, locateBoard, readProject, taskFileIds, watchBoard } from './board.ts'
import { editStatus, listProjects, resolveBacklog, SchemaError, watchTasks, type Discovery, type ListedProject, type ListedTask } from './cli.ts'
import type { Board, Problem, Project, Task, TaskRef } from './protocol.ts'
import { readProjects } from './workspace.ts'

export type SourceState =
  | { state: 'loading' }
  | { state: 'ready'; board: Board }
  | { state: Problem; message: string }

// A watch that was killed, or met a half-written config, usually works on the next try.
const REOPEN_LIMIT = 3
const REOPEN_DELAY_MS = 500
// Only a watch that stayed up this long clears the count: a CLI can print a list and exit, forever.
const SETTLED_MS = 10_000

const UNSUPPORTED = 'This board keeps its configuration in backlog.config.yml (a custom folder or root configuration), which is not supported. Boards in backlog/ or .backlog/ work.'

/**
 * Reads the board in `root` until closed. `onStale` means the board appeared, vanished or was
 * replaced, or a failed read is worth retrying: close this source and open another.
 */
export async function openSource(root: string, options: {
  /** The board in `root` is a workspace: it lists the tasks of several projects. */
  workspace?: boolean
  backlogPath: string
  io?: Discovery
  /** How long a watch must stay up to count as working. Tests shorten it. */
  settledMs?: number
  onState(state: SourceState): void
  onStale(): void
}): Promise<{ close(): Promise<void>; refresh(): void; move(task: TaskRef, status: string): Promise<void> }> {
  let closed = false
  let stale = false
  let failed = false
  let stopCli: (() => Promise<void>) | undefined
  let tasks: ListedTask[] | undefined
  let projects: Project[] = []
  // The workspace list, and the root config it was read with.
  let listed: ListedProject[] | undefined
  let listedWith: string | undefined
  let binary: string | null = null
  const watched = new Map<string, () => void>()
  let startedWith: string | undefined
  let last = ''
  let reopened = 0
  let reopening: ReturnType<typeof setTimeout> | undefined
  let queue = Promise.resolve()
  const emit = (state: SourceState) => {
    const next = JSON.stringify(state)
    if (closed || next === last) return
    last = next
    options.onState(state)
  }
  const restart = () => {
    if (closed || stale) return
    stale = true
    options.onStale()
  }
  const location = await locateBoard(root)
  const folder = location.kind === 'board' ? location.folder : undefined
  const config = () => readFile(join(root, folder!, 'config.yml'), 'utf8').catch(() => undefined)
  const fail = (state: Problem, message: string) => {
    failed = true
    emit({ state, message })
  }
  // The files of each project that can be read say which tasks are in this checkout.
  const boardTasks = async (): Promise<Task[]> => {
    const here = new Map(await Promise.all(projects.filter(item => !item.error).map(async item => {
      const location = await locateBoard(item.path)
      return [item.key, location.kind === 'board' ? await taskFileIds(item.path, location.folder) : new Set<string>()] as const
    })))
    return tasks!.flatMap(task => {
      const key = options.workspace ? task.project ?? null : null
      const ids = here.get(key)
      return ids ? [{ ...task, project: key, onOtherBranch: !ids.has(task.id.toLowerCase()) }] : []
    })
  }
  const publish = async () => {
    if (failed || !tasks || !projects.length) return
    const shown = await boardTasks()
    if (failed) return
    // The root is only a project of its own when it has tasks.
    const named = projects.filter(item => item.key !== '.' || shown.some(task => task.project === '.'))
    emit({ state: 'ready', board: { root, ...(options.workspace ? { workspace: true as const } : {}), projects: named, tasks: shown } })
  }
  const then = (step: () => Promise<void>) => {
    queue = queue.then(() => closed ? undefined : step()).catch(error => fail('cli-error', `Could not read Backlog.md: ${String(error)}`))
  }
  // A config that is half written keeps the last good one.
  const reread = async () => {
    if (!options.workspace) {
      const next = await readProject(root, folder!).catch(() => projects[0])
      projects = next ? [next] : []
      return
    }
    // The list comes from the CLI, so it is asked for only after a change to the root config.
    const now = await config()
    if (now === undefined || !isUpgraded(now)) return
    if (now !== listedWith) {
      // After a first list, a failed one keeps it: the next change to the config asks again.
      try {
        listed = await listProjects(binary!, root)
        listedWith = now
      } catch (error) { if (!listed) throw error }
    }
    projects = await readProjects(listed!, projects)
    await watchProjects()
  }
  // The root watch does not see a project's config, milestones or files being replaced.
  const watchProjects = async () => {
    const paths = new Set(listed!.filter(item => item.error === undefined && item.path !== root).map(item => item.path))
    for (const [path, stop] of watched) if (!paths.has(path)) { stop(); watched.delete(path) }
    const reload = () => then(async () => {
      await reread()
      await publish()
    })
    for (const path of paths) {
      if (watched.has(path) || closed) continue
      // A board that appears or vanishes ends its watcher, so the next read opens a new one.
      watched.set(path, await watchBoard(path, await locateBoard(path), { onData: reload, onLayout: () => { watched.delete(path); reload() } }))
    }
  }
  const closeWatcher = await watchBoard(root, location, {
    onLayout: restart,
    onData: () => then(async () => {
      if (!folder) return
      if (failed) {
        if (await config() !== startedWith) restart()
        return
      }
      // A branch switch can bring the 1.x config back. The next source refuses to start on it.
      const now = await config()
      if (stopCli && now !== undefined && !isUpgraded(now)) return restart()
      // A workspace's first read follows its first task list, which has checked the CLI's version.
      if (!options.workspace || projects.length) await reread()
      await publish()
    })
  })
  const close = async () => {
    closed = true
    closeWatcher()
    await queue
    for (const stop of watched.values()) stop()
    clearTimeout(reopening)
    await stopCli?.()
  }

  // Every start of the CLI goes through here.
  async function watchCli(binary: string): Promise<void> {
    // A change from what the last run started with is the cue to try again after giving up.
    startedWith = await config()
    if (closed) return
    if (startedWith === undefined) return fail('cli-error', `Could not read ${folder}/config.yml, so Backlog.md was not started.`)
    if (!isUpgraded(startedWith)) {
      return fail(options.workspace ? 'old-workspace' : 'old-board',
        `${options.workspace ? 'The workspace folder' : 'It'} uses the Backlog.md 1.x format. The plugin needs Backlog.md 2.1 or newer.`)
    }
    const startedAt = Date.now()
    try {
      stopCli = watchTasks(binary, root, {
        onTasks: next => then(async () => {
          tasks = next
          // Without a config that reads, this throws and says why.
          if (!projects.length) {
            if (options.workspace) await reread()
            else projects = [await readProject(root, folder!)]
          }
          await publish()
        }),
        onError: error => then(async () => {
          if (Date.now() - startedAt >= (options.settledMs ?? SETTLED_MS)) reopened = 0
          // Deleting the board folder stops the CLI too. That is a restart, not an error.
          if ((await locateBoard(root)).stamp !== location.stamp) restart()
          else if (error instanceof SchemaError) fail(error.state, error.message)
          else if (reopened < REOPEN_LIMIT) {
            reopened++
            reopening = setTimeout(() => then(async () => {
              await stopCli?.()
              await watchCli(binary)
            }), REOPEN_DELAY_MS)
          } else fail('cli-error', error.message)
        })
      })
    } catch (error) { fail('cli-error', `Could not run Backlog CLI: ${String(error)}`) }
  }

  if (location.kind === 'unsupported') emit({ state: 'unsupported-layout', message: UNSUPPORTED })
  else if (location.kind === 'none') emit({ state: 'no-backlog', message: 'This repository has no Backlog.md board in backlog/ or .backlog/.' })
  else {
    // A later change to the config is the cue to try a failed read again.
    startedWith = await config()
    binary = await resolveBacklog(options.backlogPath, options.io)
    if (!binary) fail('cli-missing', 'Backlog CLI not found. Install Backlog.md 2.1 or newer or set backlogPath to its executable.')
    else {
      // A workspace waits for the first task list: an older CLI is then reported as such.
      if (!options.workspace) await reread()
      await watchCli(binary)
    }
  }
  // For what no watch sees, such as a project folder that was renamed.
  const refresh = () => then(async () => {
    if (failed || !projects.length) return
    listedWith = undefined
    await reread()
    await publish()
  })
  // A board on screen has a CLI. The watch reports the change.
  const move = (task: TaskRef, status: string) => editStatus(binary!, root, task, status)
  return { close, refresh, move }
}
