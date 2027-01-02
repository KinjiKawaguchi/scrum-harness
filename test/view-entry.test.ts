/**
 * The entries that the other tests call past: the `publish` command and the hook of `cli.ts`, each in a process of its own that is told where this test's marker is,
 * in the place of root's, which no test can write.
 */
import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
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

/** A team with a timeline that is judged from a copy, with its drop folder. Its node program keeps what it is handed. */
function timelineTeam() {
  const sent = join(realpathSync(mkdtempSync(join(tmpdir(), 'scrum-sent-'))), 'sent')
  const agency = `${sent}.sh`
  writeFileSync(agency, `#!/bin/sh\n/bin/cat >>'${sent}'\n`, { mode: 0o755 })
  const m = machine((work) => ({ launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir: work }, Alice: { dir: work } }, mcp: { command: agency, org: 'acme', team: 'app', timeline: true } } }))
  publish(m)
  const dropRoot = join(m.top, 'drop')
  const drop = join(dropRoot, 'loom')
  mkdirSync(drop, { recursive: true })
  writeFileSync(m.p.viewMarker.path, JSON.stringify({ stateRoot: join(m.top, 'state'), viewRoot: join(m.top, 'view'), dropRoot, serviceUid: process.getuid?.() ?? 0 }))
  return { m, drop, sent }
}

const textOf = (path: string): string => (existsSync(path) ? readFileSync(path, 'utf8') : '')

/**
 * Runs `cli.ts` with the marker of the machine, and so every node process that is started from there. Each of them notes what it asks of the state folder, by the
 * names of the file functions, and that it ended.
 */
function runCli(m: Machine, args: readonly string[], input = '') {
  const [preload, asked, ended] = ['watch.mjs', 'asked', 'ended'].map((name) => join(m.top, name)) as [string, string, string]
  writeFileSync(preload, `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { VIEW_MARKER } from '${source('view/marker.ts')}'
Object.assign(VIEW_MARKER, ${JSON.stringify(m.p.viewMarker)})
const append = fs.appendFileSync
for (const name of ['openSync', 'readFileSync', 'writeFileSync', 'appendFileSync', 'mkdirSync', 'readdirSync', 'renameSync', 'existsSync', 'statSync', 'lstatSync', 'accessSync']) {
  const real = fs[name]
  fs[name] = (path, ...rest) => {
    if (String(path).startsWith(${JSON.stringify(`${m.p.dir}/`)})) append(${JSON.stringify(asked)}, name + ' ' + path + '\\n')
    return real(path, ...rest)
  }
}
syncBuiltinESMExports()
process.on('exit', () => append(${JSON.stringify(ended)}, process.argv[2] + '\\n'))
`)
  const env = { PATH: '/nowhere', HOME: m.top, SCRUM_STATE_DIR: m.p.dir, SCRUM_NAME: 'Alice', NODE_OPTIONS: `--import=${pathToFileURL(preload).href}` }
  const done = spawnSync(process.execPath, ['--no-warnings', fileURLToPath(new URL('../src/cli.ts', import.meta.url)), ...args], { input, env, encoding: 'utf8', timeout: 60_000 })
  return { status: done.status, stderr: done.stderr, asked: () => textOf(asked), ended: () => textOf(ended) }
}

/** Runs what is asked with the folder of the states closed, as it is to the account of the sessions. */
async function withStatesClosed(m: Machine, run: () => void | Promise<void>): Promise<void> {
  const states = dirname(m.p.dir)
  chmodSync(states, 0o000)
  try {
    await run()
  } finally {
    chmodSync(states, 0o755)
  }
}

const QUEUED = JSON.stringify({ session_id: 'sid-1', tool_name: 'TaskCreate', tool_input: { subject: 'write the test' }, tool_response: { task: { id: '1', subject: 'write the test' } } })

describe('the entries of a team that is judged from a copy', () => {
  it('have the hook of a timeline and the sender it starts go by the copy and the drop folder, and ask nothing of the state folder', async () => {
    const t = timelineTeam()
    await withStatesClosed(t.m, async () => {
      const hook = runCli(t.m, ['timeline', 'PostToolUse'], QUEUED)
      assert.deepEqual([hook.status, hook.stderr], [0, ''])
      // The sender is a process of its own, which the hook does not wait for.
      for (let waited = 0; waited < 600 && !hook.ended().includes('timeline-send'); waited += 1) await new Promise((resolve) => setTimeout(resolve, 100))
      assert.match(hook.ended(), /timeline-send/)
      assert.match(textOf(t.sent), /write the test/)
      assert.notDeepEqual(readdirSync(join(t.drop, 'timeline')), [])
      assert.equal(hook.asked(), '')
    })
  })

  it('end the hook of a timeline and its sender quietly where there is no drop folder to write in', async () => {
    const t = timelineTeam()
    rmSync(t.drop, { recursive: true })
    await withStatesClosed(t.m, () => {
      for (const args of [['timeline', 'PostToolUse'], ['timeline-send', 'sid-1']]) {
        const done = runCli(t.m, args, QUEUED)
        assert.deepEqual([done.status, done.stderr, done.asked()], [0, '', ''], args[0])
      }
      assert.equal(textOf(t.sent), '')
    })
  })

  it('keep a failure of the hook of a timeline in the drop folder, and stop nothing', async () => {
    const t = timelineTeam()
    // A file where the queue's folder is to be.
    writeFileSync(join(t.drop, 'timeline'), '')
    await withStatesClosed(t.m, () => {
      const done = runCli(t.m, ['timeline', 'PostToolUse'], QUEUED)
      assert.deepEqual([done.status, done.stderr, done.asked()], [0, '', ''])
    })
    assert.match(textOf(join(t.drop, 'log', 'errors.log')), /timeline/)
  })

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
