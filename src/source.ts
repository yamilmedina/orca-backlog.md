// Turns one repository into Board snapshots: the CLI's tasks plus what only the folder knows.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { isUpgraded, locateBoard, readProject, taskFileIds, watchBoard } from './board.ts'
import { resolveBacklog, SchemaError, watchTasks, type Discovery, type ListedTask } from './cli.ts'
import type { Board, Problem, Project } from './protocol.ts'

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
  backlogPath: string
  io?: Discovery
  /** How long a watch must stay up to count as working. Tests shorten it. */
  settledMs?: number
  onState(state: SourceState): void
  onStale(): void
}): Promise<{ close(): Promise<void> }> {
  let closed = false
  let stale = false
  let failed = false
  let stopCli: (() => Promise<void>) | undefined
  let tasks: ListedTask[] | undefined
  let project: Project | undefined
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
  const publish = async () => {
    if (failed || !tasks || !project) return
    const here = await taskFileIds(root, folder!)
    if (failed) return
    emit({ state: 'ready', board: { root, projects: [project], tasks: tasks.map(task => ({ ...task, project: null, onOtherBranch: !here.has(task.id.toLowerCase()) })) } })
  }
  const then = (step: () => Promise<void>) => {
    queue = queue.then(() => closed ? undefined : step()).catch(error => fail('cli-error', `Could not read Backlog.md: ${String(error)}`))
  }
  // A config that is half written keeps the last good one.
  const reread = async () => { project = await readProject(root, folder!).catch(() => project) }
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
      await reread()
      await publish()
    })
  })
  const close = async () => {
    closed = true
    closeWatcher()
    await queue
    clearTimeout(reopening)
    await stopCli?.()
  }

  // Every start of the CLI goes through here.
  async function watchCli(binary: string): Promise<void> {
    // A change from what the last run started with is the cue to try again after giving up.
    startedWith = await config()
    if (closed) return
    if (startedWith === undefined) return fail('cli-error', `Could not read ${folder}/config.yml, so Backlog.md was not started.`)
    if (!isUpgraded(startedWith)) return fail('old-board', 'It uses the Backlog.md 1.x format. The plugin needs Backlog.md 2.1 or newer.')
    const startedAt = Date.now()
    try {
      stopCli = watchTasks(binary, root, {
        onTasks: next => then(async () => {
          tasks = next
          // Without a config that reads, this throws and says why.
          project ??= await readProject(root, folder!)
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
    const binary = await resolveBacklog(options.backlogPath, options.io)
    if (!binary) fail('cli-missing', 'Backlog CLI not found. Install Backlog.md 2.1 or newer or set backlogPath to its executable.')
    else {
      await reread()
      await watchCli(binary)
    }
  }
  return { close }
}
