// A small stand-in for the worker's `orca` object. Orca's test kit cannot change settings in a
// worker or act between two steps of a request; this can.
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'

export const cli = fileURLToPath(new URL('./fixtures/backlog.cjs', import.meta.url))

export const listed = (id: string, over: object = {}) => ({ id, title: id, status: 'To Do', labels: [], ...over })
export const list = (...tasks: object[]) => JSON.stringify({ schemaVersion: 3, kind: 'task-list', tasks })

/** A made-up repository whose list holds TASK-1, with a file for it. */
export async function fakeRepo(...tasks: object[]): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'backlog-fake-')))
  await mkdir(join(root, 'backlog/tasks'), { recursive: true })
  await writeFile(join(root, 'backlog/config.yml'), 'backlog_data_version: 1\nstatuses: ["To Do", "Done"]\n')
  await writeFile(join(root, 'backlog/tasks/task-1 - a.md'), 'x')
  await writeFile(join(root, 'list.json'), list(...(tasks.length ? tasks : [listed('TASK-1')])))
  return root
}

/** What `workspace list --json` prints: the root, then one row per project, `id` being the folder. */
export const workspaceList = (root: string, ...projects: (string | { id: string; name?: string; path?: string; error?: string })[]) => JSON.stringify({
  schemaVersion: 3, kind: 'workspace-list',
  projects: [{ id: '.', name: 'Shops', path: root, isSuperproject: true }, ...projects.map(item => {
    const { id, name = id, ...rest } = typeof item === 'string' ? { id: item } : item
    return { id, name, path: join(root, id), ...rest }
  })]
})

/** A board in `root`, with a file for each of the ids. */
export async function fakeBoard(root: string, config = 'backlog_data_version: 1\nstatuses: ["To Do", "Done"]\n', ids = ['task-1']): Promise<string> {
  await mkdir(join(root, 'backlog/tasks'), { recursive: true })
  await writeFile(join(root, 'backlog/config.yml'), config)
  for (const id of ids) await writeFile(join(root, `backlog/tasks/${id} - a.md`), 'x')
  return root
}

export const workspaceConfig = 'backlog_data_version: 1\nproject_name: "Shops"\nstatuses: ["To Do", "Done"]\nprojects: ["./flower-shop", "./book-shop"]\n'

/** A made-up workspace of two projects that both have TASK-1. */
export async function fakeWorkspace(): Promise<string> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'backlog-space-')))
  await fakeBoard(root, workspaceConfig, [])
  for (const key of ['flower-shop', 'book-shop']) await fakeBoard(join(root, key))
  await writeFile(join(root, 'workspace.json'), workspaceList(root, 'flower-shop', 'book-shop'))
  await writeFile(join(root, 'list.json'), list(listed('TASK-1', { project: 'flower-shop' }), listed('TASK-1', { project: 'book-shop' })))
  return root
}

export function fakeOrca(roots: Record<string, string>) {
  let focus = Object.keys(roots)[0]
  let settings: Record<string, unknown> = { backlogPath: cli }
  const handlers = new Map<string, (input: unknown) => unknown>()
  let onFocus: ((event: unknown) => unknown) | undefined
  let onSettings: (() => void) | undefined
  const calls: { method: string; params: unknown }[] = []
  const posts: unknown[] = []
  /** Host of a workspace that is not on this computer. */
  const hosts: Record<string, string> = {}
  /** Runs once, inside the next call of its method, before that call is answered. */
  const during = new Map<string, () => unknown>()
  /** Methods this Orca does not have. */
  const missing = new Set<string>()
  const context = () => ({ workspaceId: focus, branch: 'main', displayName: focus, terminals: [] })
  const results: Record<string, (params?: unknown) => unknown> = {
    'workspace.readContext': context,
    'workspace.list': () => ({ truncated: false, workspaces: Object.entries(roots).map(([id, path]) => ({ id, path, kind: 'worktree', name: id, branch: 'main', hostId: hosts[id] ?? 'local', projectId: `project-${id}` })) }),
    'project.list': () => ({ truncated: false, projects: Object.entries(roots).map(([id, path]) => ({ id: `project-${id}`, name: id, path, hostId: 'local', kind: 'git' })) })
  }
  const orca = {
    grantedCapabilities: ['settings:own'],
    host: {
      has: (method: string) => !missing.has(method),
      async call(method: string, params?: unknown) {
        calls.push({ method, params })
        const act = during.get(method)
        during.delete(method)
        await act?.()
        return results[method]?.(params) ?? {}
      }
    },
    settings: {
      get: async () => ({ ...settings }),
      onDidChange(listener: () => void) { onSettings = listener; return { dispose() {} } }
    },
    panels: {
      handle(name: string, handler: (input: unknown) => unknown) { handlers.set(name, handler); return { dispose() {} } },
      post(_event: string, payload: unknown) { posts.push(payload) }
    },
    events: { on(_event: string, listener: (event: unknown) => unknown) { onFocus = listener; return { dispose() {} } } },
    log() {}
  } as unknown as OrcaWorkerApi
  return {
    orca, calls, posts, during, hosts, missing,
    /** What each method answers. A test may replace one, or make it throw. */
    answers: results,
    /** Like Orca, refuses an answer that JSON cannot carry, such as a key set to undefined. */
    request: async <T>(name: string, input?: unknown) => {
      const answer = await handlers.get(name)!(input)
      assert.deepStrictEqual(answer, JSON.parse(JSON.stringify(answer)))
      return answer as T
    },
    /** Moves the focus and tells the worker, without waiting for it to read the board. */
    focus(id: string) { focus = id; void onFocus?.({ context: context() }) },
    /** The focus Orca would report, without the event having arrived yet. */
    moveSilently(id: string) { focus = id },
    changeSettings(patch: Record<string, unknown>) { settings = { ...settings, ...patch }; onSettings?.() }
  }
}
