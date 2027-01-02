/**
 * bin/scrum for a member's session of another user, with a frame of a message waiting in the drop folder: the hook that takes the frame runs where what it prints is
 * read. The script and node run as they are, but for the user id node is told it has, so that the folder of the frames is another user's as it is on a machine.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { talkWithOf } from '../src/talk/target.ts'
import { config as base } from './helpers.ts'
import { world } from './talk-fixture.ts'

const BIN = fileURLToPath(new URL('../bin/scrum', import.meta.url))
const TEXT = 'a message left for Alice'
const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

function setup() {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-drop-frame-')))
  const [state, home, fakeBin, done] = ['state', 'home', 'bin', 'node-done'].map((name) => join(dir, name)) as [string, string, string, string]
  const drop = join(state, 'drop')
  const inbox = join(drop, 'inbox', talkWithOf('Alice'))
  for (const folder of [join(state, 'cache'), home, fakeBin, inbox, join(drop, 'shown'), join(drop, 'sessions')]) mkdirSync(folder, { recursive: true })
  const talk = { enabled: true, rootKey: world().root.publicKey, owner: 'owner', org: 'acme', team: 'app' }
  writeFileSync(join(state, 'config.json'), JSON.stringify({ ...base, techlead: 'Lead', members: ['Alice'], runtime: { talk } }))
  // As the harness writes it: nothing to start node for after a call, and Alice a member.
  writeFileSync(join(state, 'cache', 'shell-patterns'), 'gh pr merge\nset-status\n1\n0\nLead\nAlice\n0\n0\n0\n')
  const preload = join(dir, 'another-user.mjs')
  writeFileSync(preload, 'const uid = process.getuid()\nprocess.getuid = () => uid + 1\n')
  writeFileSync(join(fakeBin, 'node'), `#!/bin/sh\n'${process.execPath}' --import '${pathToFileURL(preload).href}' "$@"\ncode=$?\necho "$code" >>'${done}'\nexit "$code"\n`)
  chmodSync(join(fakeBin, 'node'), 0o755)
  const leave = (): void => {
    const frame = { frame: TEXT, expiresAt: new Date(Date.now() + 3_600_000).toISOString() }
    writeFileSync(join(inbox, `${new Date().toISOString().replaceAll(':', '-')}-0123456789ab.json`), JSON.stringify(frame))
  }
  /** What the session reads of one hook call, once the node it started has ended. */
  const hook = async (event: string): Promise<string> => {
    const env = { PATH: `${fakeBin}:/usr/bin:/bin`, HOME: home, SCRUM_STATE_DIR: state, SCRUM_DROP_DIR: drop, SCRUM_NAME: 'Alice' }
    const run = spawnSync(BIN, ['hook', event], { input: JSON.stringify({ session_id: 'sid-1', tool_name: 'Read', tool_input: {} }), env, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    for (let waited = 0; waited < 20_000 && !existsSync(done); waited += 100) await wait(100)
    return run.stdout
  }
  const taken = (): number => readdirSync(join(drop, 'shown')).length
  const log = (): string => (existsSync(done) ? readFileSync(done, 'utf8') : '')
  return { hook, leave, taken, log }
}

describe('a frame of a message that waits in the drop folder', () => {
  for (const event of ['UserPromptSubmit', 'PostToolUse']) {
    it(`reaches the session at a member's ${event}`, async () => {
      const t = setup()
      t.leave()
      const out = await t.hook(event)
      assert.ok(out.includes(TEXT), `the session read ${JSON.stringify(out)}, ${t.taken()} frame(s) were taken, node ended with ${JSON.stringify(t.log())}`)
      assert.equal(t.taken(), 1)
    })
  }
})
