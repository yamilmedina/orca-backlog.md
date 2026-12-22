// Turns one repository into Board snapshots: the CLI's tasks plus what only the folder knows.
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { locateBoard, readProject, taskFileIds, watchBoard } from './board.ts'
import { resolveBacklog, SchemaError, watchTasks, type Discovery, type ListedTask } from './cli.ts'
import type { Board, Problem, Project } from './protocol.ts'

export type SourceState =
  | { state: 'loading' }
  | { state: 'ready'; board: Board }
  | { state: Problem; message: string }

const UNSUPPORTED = 'This board keeps its configuration in backlog.config.yml (a custom folder or root configuration), which is not supported. Boards in backlog/ or .backlog/ work.'

/**
 * Reads the board in `root` until closed. `onStale` means the board appeared, vanished or was
 * replaced, or a failed read is worth retrying: close this source and open another.
 */
export async function openSource(root: string, options: {
  backlogPath: string
  io?: Discovery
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
      await reread()
      await publish()
    })
  })
  const close = async () => {
    closed = true
    closeWatcher()
    await stopCli?.()
    await queue
  }

  if (location.kind === 'unsupported') emit({ state: 'unsupported-layout', message: UNSUPPORTED })
  else if (location.kind === 'none') emit({ state: 'no-backlog', message: 'This repository has no Backlog.md board in backlog/ or .backlog/.' })
  else {
    // A later change to the config is the cue to try a failed read again.
    startedWith = await config()
    const binary = await resolveBacklog(options.backlogPath, options.io)
    if (!binary) fail('cli-missing', 'Backlog CLI not found. Install Backlog.md 2.x or set backlogPath to its executable.')
    else {
      await reread()
      try {
        stopCli = watchTasks(binary, root, {
          onTasks: next => then(async () => {
            tasks = next
            // Without a config that reads, this throws and says why.
            project ??= await readProject(root, folder!)
            await publish()
          }),
          onError: error => then(async () => {
            // Deleting the board folder stops the CLI too. That is a restart, not an error.
            if ((await locateBoard(root)).stamp !== location.stamp) restart()
            else if (error instanceof SchemaError) fail(error.state, error.message)
            else fail('cli-error', error.message)
          })
        })
      } catch (error) { fail('cli-error', `Could not run Backlog CLI: ${String(error)}`) }
    }
  }
  return { close }
}
