/**
 * bin/scrum for a team judged from a copy: it takes the file of patterns written beside the copy only to not start node, and asks node in every other case. The
 * script runs as it is but for the folder of root's files, and node is a program that only notes that it was started.
 */
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { SHELL_FILE } from '../src/view/files.ts'
import { publishView } from '../src/view/publish.ts'
import { fakePorts } from './fake-ports.ts'
import { NOW } from './helpers.ts'
import { machine, ME } from './view-fixture.ts'

const SCRIPT = readFileSync(join(import.meta.dirname, '..', 'bin', 'scrum'), 'utf8')
/** The folder of the program that writes the file here, which the script under test is placed under too: each takes the other's name from its folder. */
const PROGRAM = basename(join(import.meta.dirname, '..'))

describe('bin/scrum of a team that is judged from a copy', { skip: ME === 0 && 'root writes into a folder of any mode' }, () => {
  // A team with no ticket sessions, so no folder of keys: its file does not have node asked about every call.
  const m = machine((work) => ({ launch: { tmuxSession: 'team', defaults: { model: 'model-a' }, members: { Lead: { dir: work }, Alice: { dir: work } } } }))
  const [stateRoot, viewRoot, etc, bin] = [join(m.top, 'state'), join(m.top, 'view'), join(m.top, 'etc'), join(m.top, PROGRAM, 'bin')]
  const team = join(stateRoot, 'loom')
  const beside = join(m.viewDir, SHELL_FILE)
  const roots = join(etc, 'view-roots')
  const started = join(m.top, 'node-started')
  for (const folder of [etc, bin, join(m.top, 'path'), join(stateRoot, 'other'), join(viewRoot, 'other')]) mkdirSync(folder, { recursive: true })
  assert.equal(SCRIPT.split('/etc/scrum-harness/').length, 3, 'the two files of root that the script names')
  writeFileSync(join(bin, 'scrum'), SCRIPT.replaceAll('/etc/scrum-harness/', `${etc}/`), { mode: 0o755 })
  // The link by which the program in use is started.
  symlinkSync(join(m.top, PROGRAM), join(m.top, 'current'))
  writeFileSync(join(m.top, 'path', 'node'), `#!/bin/sh\n: >'${started}'\n`, { mode: 0o755 })
  writeFileSync(join(etc, 'view.json'), '{}')
  const ports = fakePorts()
  publishView({ p: m.p, ports: { ...ports, actions: { ...ports.actions, shellPatterns: () => ({ post: 'set-status', pre: 'set-status' }) } }, now: NOW })
  const written = readFileSync(beside, 'utf8')
  const asRoot = (path: string, text: string): void => {
    if (existsSync(path)) chmodSync(path, 0o644)
    writeFileSync(path, text)
    chmodSync(path, 0o444)
  }
  asRoot(roots, `${stateRoot}\n${viewRoot}\n`)
  /** The copy is closed to the session account as root and the service account's modes close it; the states too. */
  const close = (): void => {
    for (const folder of [etc, viewRoot, m.viewDir, join(viewRoot, 'other')]) chmodSync(folder, 0o555)
    if (existsSync(beside)) chmodSync(beside, 0o444)
    chmodSync(stateRoot, 0o000)
  }
  const open = (): void => {
    for (const folder of [stateRoot, etc, viewRoot, m.viewDir, join(viewRoot, 'other')]) chmodSync(folder, 0o755)
    if (existsSync(beside)) chmodSync(beside, 0o644)
  }
  after(open)

  /** Whether the hook before this call starts node, for a session given this state folder. */
  const asksNode = (state: string, command = 'ls', cwd = '/', script = join(bin, 'scrum')): boolean => {
    rmSync(started, { force: true })
    const input = JSON.stringify({ session_id: 's1', tool_name: 'Bash', cwd, tool_input: { command } })
    const run = spawnSync(script, ['hook', 'PreToolUse'], { input, env: { PATH: `${join(m.top, 'path')}:/usr/bin:/bin`, HOME: m.top, SCRUM_STATE_DIR: state, SCRUM_NAME: 'Alice' }, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
    return existsSync(started)
  }
  const closed = (look: () => void): void => {
    close()
    try {
      look()
    } finally {
      open()
    }
  }

  it('writes beside the copy the lines of the state folder\'s own file, their form and the names of the folders that are kept', () => {
    const lines = written.split('\n')
    assert.deepEqual([lines.length, lines[1]?.startsWith('set-status'), lines[4], lines[5], lines[9], lines[10]], [12, true, 'Lead', 'Alice', 'view-patterns 1', 'state|view'])
  })

  it('starts no node for a call the file beside the copy has nothing on, and starts it for one it has', () => {
    closed(() => {
      assert.equal(asksNode(team), false)
      for (const command of ['./set-status 43 Done', `rm -rf ${m.viewDir}`, 'echo x >/somewhere/view/a']) assert.equal(asksNode(team, command), true, command)
      assert.equal(asksNode(team, 'ls', m.viewDir), true)
    })
  })

  it('takes the file of its own program alone, by whatever link the script is started', () => {
    closed(() => assert.equal(asksNode(team, 'ls', '/', join(m.top, 'current', 'bin', 'scrum')), false))
    const another = join(m.viewDir, 'shell-patterns-another')
    renameSync(beside, another)
    closed(() => assert.equal(asksNode(team), true))
    renameSync(another, beside)
  })

  it('asks node for a state folder that is spelled any other way', () => {
    const linked = join(m.top, 'linked')
    symlinkSync(team, linked)
    closed(() => {
      for (const state of [linked, `${team}/`, `${stateRoot}//loom`, `${team}/../loom`, `${stateRoot}/.loom`, `${stateRoot}/Loom`, stateRoot, `${stateRoot}/other`]) {
        assert.equal(asksNode(state), true, state)
      }
    })
  })

  it('takes no file of another team for a link that bears its name, however loose it is', () => {
    const elsewhere = join(m.top, 'other')
    symlinkSync(team, elsewhere)
    asRoot(join(viewRoot, 'other', SHELL_FILE), written)
    closed(() => assert.equal(asksNode(elsewhere), true))
  })

  it('asks node where the file of root or the file beside the copy is not whole', () => {
    const roots2 = `${stateRoot}\n${viewRoot}\n`
    for (const text of ['', `${stateRoot}\n`, `${roots2}more\n`, `${roots2}more`, `state\n${viewRoot}\n`, `${stateRoot}\nview\n`]) {
      asRoot(roots, text)
      closed(() => assert.equal(asksNode(team), true, JSON.stringify(text)))
    }
    asRoot(roots, roots2)
    const lines = written.split('\n')
    for (const text of ['', lines.slice(0, 9).join('\n'), written.replace('view-patterns 1', 'view-patterns 2'), `${lines.slice(0, 10).join('\n')}\n\n`]) {
      asRoot(beside, text)
      closed(() => assert.equal(asksNode(team), true, JSON.stringify(text)))
    }
    asRoot(beside, written)
    closed(() => assert.equal(asksNode(team), false))
  })

  it('asks node where this account can write what it would go by', () => {
    closed(() => {
      for (const path of [roots, beside, m.viewDir, viewRoot]) {
        const mode = path === roots || path === beside ? 0o444 : 0o555
        chmodSync(path, mode | 0o200)
        assert.equal(asksNode(team), true, path)
        chmodSync(path, mode)
      }
    })
  })

  it('takes nothing beside a copy where there is no marker', () => {
    rmSync(join(etc, 'view.json'), { force: true })
    closed(() => assert.equal(asksNode(team), true))
  })
})
