import assert from 'node:assert/strict'
import { access, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import type { Discovery } from './cli.ts'
import { cli, fakeOrca, fakeRepo } from './fake-orca.ts'
import type { ActionPreview, Snapshot } from './protocol.ts'
import activate, { deactivate } from './worker.ts'

const roots: string[] = []
afterEach(async () => {
  await deactivate()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

const io = (lookupMs = 0): Discovery => ({
  home: '/fake', shell: '/bin/zsh',
  executable: async path => path === cli,
  lookup: async () => { await delay(lookupMs); throw new Error('not found') }
})

async function start(lookupMs = 0) {
  const one = await fakeRepo()
  const two = await fakeRepo()
  roots.push(one, two)
  const fake = fakeOrca({ one, two })
  await activate(fake.orca, io(lookupMs))
  const get = () => fake.request<Snapshot>('tasks.get')
  const until = async (check: (value: Snapshot) => boolean) => {
    const deadline = Date.now() + 5000
    for (;;) {
      const value = await get()
      if (check(value)) return value
      if (Date.now() > deadline) throw new Error(`Timed out: ${JSON.stringify(value)}`)
      await delay(10)
    }
  }
  const readyOn = (root: string) => until(value => value.state === 'ready' && value.board.root === root)
  await readyOn(one)
  return { one, two, fake, get, until, readyOn }
}

const exists = (path: string) => access(path).then(() => true, () => false)

test('a focus change right after a backlogPath change still wins', async () => {
  const run = await start(200)
  run.fake.changeSettings({ backlogPath: '/opt/part' })
  await delay(20)
  run.fake.changeSettings({ backlogPath: cli })
  await delay(50)
  run.fake.focus('two')
  await run.readyOn(run.two)
  await delay(1000)
  const value = await run.get()
  assert.equal(value.state === 'ready' && value.board.root, run.two)
})
