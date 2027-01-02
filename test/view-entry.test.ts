/**
 * The entries that the other tests call past: the `publish` command and the hook of `cli.ts`, each in a process of its own that is told where this test's marker is,
 * in the place of root's, which no test can write.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { SHELL_FILE } from '../src/view/files.ts'
import { machine, publish, type Machine } from './view-fixture.ts'

const source = (path: string): string => new URL(`../src/${path}`, import.meta.url).href

/** Runs node with the marker of the machine in the place of root's. Nothing of the search path is there to be run. */
function runNode(m: Machine, args: readonly string[], input = '') {
  const preload = join(m.top, 'marker.mjs')
  writeFileSync(preload, `import { VIEW_MARKER } from '${source('view/marker.ts')}'\nObject.assign(VIEW_MARKER, ${JSON.stringify(m.p.viewMarker)})\n`)
  const env = { PATH: '/nowhere', HOME: m.top, SCRUM_STATE_DIR: m.p.dir, SCRUM_NAME: 'Alice' }
  return spawnSync(process.execPath, ['--no-warnings', '--import', pathToFileURL(preload).href, ...args], { input, env, encoding: 'utf8', timeout: 60_000 })
}

describe('the entries of a team that is judged from a copy', () => {
  it('have the `publish` command write no patterns where the sessions do not run the program yet', () => {
    const m = machine()
    const isWritten = (inUse: 'no' | 'yes'): boolean => {
      const script = `const { COMMANDS } = await import('${source('service/commands.ts')}')\nconsole.log((await COMMANDS.get('publish').run({ flags: { 'in-use': '${inUse}' } })).status)`
      const done = runNode(m, ['--input-type=module', '-e', script])
      assert.deepEqual([done.status, done.stdout], [0, '0\n'], done.stderr)
      return existsSync(join(m.viewDir, SHELL_FILE))
    }
    assert.deepEqual([isWritten('no'), isWritten('yes')], [false, true])
  })

  it('have the hook of `cli.ts` judge from the copy where the state folder is closed', () => {
    const m = machine()
    publish(m)
    const call = { session_id: 's1', tool_name: 'Write', tool_input: { file_path: join(m.viewDir, 'mine.json'), content: '{}' } }
    const states = dirname(m.p.dir)
    chmodSync(states, 0o000)
    try {
      const done = runNode(m, [fileURLToPath(new URL('../src/cli.ts', import.meta.url)), 'hook', 'PreToolUse'], JSON.stringify(call))
      assert.equal(done.status, 0, done.stderr)
      assert.match(done.stdout, /"permissionDecision":"deny"/)
    } finally {
      chmodSync(states, 0o755)
    }
  })
})
