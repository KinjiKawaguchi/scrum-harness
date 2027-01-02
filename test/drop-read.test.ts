import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { chmodSync, closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, openSync, readdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gitWorktrees } from '../src/adapters/git/worktrees.ts'
import { removeScratch } from '../src/adapters/git/scratch.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { appendLine, DROP_FILE_MAX, paths, readBounded, readDropJson, readTeamUid, removeDropEntry, writeJson } from '../src/store.ts'
import { readAuthRefusals } from '../src/team/auth-refusal.ts'
import { readShellRuns } from '../src/team/shell-wait.ts'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { fakePorts } from './fake-ports.ts'
import { config, NOW } from './helpers.ts'

/** An owner that no file has, so that a file of this process passes the check of the owner and each other check stands alone. */
const NOBODY = -2
const folder = (): string => mkdtempSync(join(tmpdir(), 'scrum-drop-'))
const GOOD = '{"name":"app-42"}'

describe('a report read from a drop folder, one check at a time', () => {
  it('is read from a plain file that has one name, when no check is against it', () => {
    const file = join(folder(), 'a.json')
    writeFileSync(file, GOOD)
    assert.deepEqual(readDropJson(file, null, NOBODY), { name: 'app-42' })
  })

  it('is not read through a link, the check of the open itself', () => {
    const dir = folder()
    writeFileSync(join(dir, 'real.json'), GOOD)
    symlinkSync(join(dir, 'real.json'), join(dir, 'link.json'))
    assert.equal(readDropJson(join(dir, 'link.json'), null, NOBODY), null)
  })

  it('is not read from a file with a second name, whichever name it is opened by', () => {
    const dir = folder()
    writeFileSync(join(dir, 'a.json'), GOOD)
    linkSync(join(dir, 'a.json'), join(dir, 'b.json'))
    assert.equal(readDropJson(join(dir, 'a.json'), null, NOBODY), null)
    assert.equal(readDropJson(join(dir, 'b.json'), null, NOBODY), null)
  })

  it('is not read from a file of the harness user\'s own, the owner given', () => {
    const file = join(folder(), 'a.json')
    writeFileSync(file, GOOD)
    assert.equal(readDropJson(file, null, process.getuid?.()), null)
  })

  it('is read only from a file of the team\'s user, when the setup wrote who that is, and from any other file when it did not', () => {
    const file = join(folder(), 'a.json')
    writeFileSync(file, GOOD)
    const mine = process.getuid?.() as number
    assert.deepEqual(readDropJson(file, null, NOBODY, undefined, mine), { name: 'app-42' })
    assert.equal(readDropJson(file, null, NOBODY, undefined, mine + 1), null, 'a file of another account')
    assert.deepEqual(readDropJson(file, null, NOBODY, undefined, undefined), { name: 'app-42' }, 'no user written, no check of it')
    assert.equal(readDropJson(file, null, mine, undefined, mine), null, 'the harness user\'s own file stays refused')
  })

  it('reads the user id the setup wrote, and nothing else for one that is not a plain number', () => {
    const dir = folder()
    const read = (text: string): number | undefined => {
      writeFileSync(join(dir, 'team-uid'), text)
      return readTeamUid(join(dir, 'team-uid'))
    }
    assert.equal(read('1103\n'), 1103)
    for (const odd of ['', 'abc\n', '-1\n', '12 13\n', '99999999999\n', '1e3\n']) assert.equal(read(odd), undefined, JSON.stringify(odd))
    assert.equal(readTeamUid(join(dir, 'missing')), undefined)
    // Only a plain file of the harness user: a link to a good file, a folder, and a file of another owner are none.
    writeFileSync(join(dir, 'real'), '1103\n')
    symlinkSync(join(dir, 'real'), join(dir, 'link'))
    mkdirSync(join(dir, 'folder'))
    assert.equal(readTeamUid(join(dir, 'real')), 1103)
    assert.equal(readTeamUid(join(dir, 'link')), undefined, 'a link')
    assert.equal(readTeamUid(join(dir, 'folder')), undefined, 'a folder')
    assert.equal(readTeamUid(join(dir, 'real'), (process.getuid?.() ?? 0) + 1), undefined, 'a file of another owner')
    linkSync(join(dir, 'real'), join(dir, 'second-name'))
    assert.equal(readTeamUid(join(dir, 'real')), undefined, 'a file with a second name')
    writeFileSync(join(dir, 'long'), `${'1'.repeat(200)}\n`)
    assert.equal(readTeamUid(join(dir, 'long')), undefined, 'a file that is too long to be a number')
  })

  it('is not read from a file that is too long, nor from one that holds too much as it is read', () => {
    const file = join(folder(), 'a.json')
    writeFileSync(file, `{"name":"${'x'.repeat(DROP_FILE_MAX)}"}`)
    assert.equal(readDropJson(file, null, NOBODY), null)
    const descriptor = openSync(file, 'r')
    assert.equal(readBounded(descriptor, DROP_FILE_MAX), null)
    closeSync(descriptor)
  })

  it('is read in whole by the bounded read when it fills the limit exactly, and not when it is one byte over', () => {
    const file = join(folder(), 'a.json')
    writeFileSync(file, 'x'.repeat(10))
    let descriptor = openSync(file, 'r')
    assert.equal(readBounded(descriptor, 10), 'x'.repeat(10))
    closeSync(descriptor)
    descriptor = openSync(file, 'r')
    assert.equal(readBounded(descriptor, 9), null)
    closeSync(descriptor)
  })

  it('is not read when the file is made longer after it was measured: the read is bounded, not whole', () => {
    const file = join(folder(), 'a.json')
    writeFileSync(file, '{"name":"short"}')
    assert.deepEqual(readDropJson(file, null, NOBODY), { name: 'short' }, 'the same file, left as it is, is read')
    const longer = (): void => writeFileSync(file, `{"name":"${'x'.repeat(DROP_FILE_MAX * 2)}"}`)
    assert.equal(readDropJson(file, null, NOBODY, longer), null)
  })

  it('is not read from a folder, and does not hold the reader when it is a pipe that no one writes', () => {
    const dir = folder()
    mkdirSync(join(dir, 'x.json'))
    assert.equal(readDropJson(join(dir, 'x.json'), null, NOBODY), null)
    const made = spawnSync('mkfifo', [join(dir, 'p.json')])
    assert.equal(made.status, 0)
    // The read runs in a process of its own, with a time limit: a read that waited for a writer would never come back.
    const program = `import { readDropJson } from ${JSON.stringify(new URL('../src/store.ts', import.meta.url).href)}; console.log(String(readDropJson(${JSON.stringify(join(dir, 'p.json'))}, null, ${NOBODY})))`
    const done = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', '--input-type=module', '-e', program], { encoding: 'utf8', timeout: 8000 })
    assert.equal(done.status, 0, done.stderr)
    assert.equal(done.stdout.trim(), 'null')
  })
})

describe('the reading of a drop folder that holds what a session can put there', () => {
  it('counts the notes of the user the setup wrote and no others, in the reading of both kinds of note', () => {
    const dir = folder()
    const note = { sessionId: 'id', name: 'app-42', pid: null, run: { since: NOW.toISOString(), command: 'pnpm' } }
    writeFileSync(join(dir, 'a.json'), JSON.stringify(note))
    const names = new Set(['app-42'])
    const mine = process.getuid?.() as number
    const owned = (): void => undefined
    assert.equal(readShellRuns(dir, NOW, true, names, NOBODY, mine, owned).length, 1)
    writeFileSync(join(dir, 'a.json'), JSON.stringify(note))
    assert.equal(readShellRuns(dir, NOW, true, names, NOBODY, mine + 1, owned).length, 0, 'the file of another account is not counted, and is taken away')
    assert.deepEqual(readdirSync(dir), [])
    const refusals = folder()
    writeFileSync(join(refusals, 'a.json'), JSON.stringify({ sessionId: 'id', name: 'app-42', pid: null, at: NOW.toISOString(), login: '/home/acme/.claude' }))
    assert.equal(readAuthRefusals(refusals, NOW, true, names, undefined, NOBODY, mine).length, 1)
    assert.equal(readAuthRefusals(refusals, NOW, true, names, undefined, NOBODY, mine + 1).length, 0)
  })

  it('goes on past a folder and a link named like a report, and removes only the names that are not a folder', () => {
    const dir = folder()
    mkdirSync(join(dir, 'x.json'))
    writeFileSync(join(dir, 'x.json', 'inside'), 'kept')
    symlinkSync('/nonexistent-target', join(dir, 'l.json'))
    assert.deepEqual(readShellRuns(dir, NOW, true, null, undefined, undefined, () => undefined), [])
    assert.ok(existsSync(join(dir, 'x.json', 'inside')), 'what is in a folder is left alone')
    assert.deepEqual(readdirSync(dir).sort(), ['x.json'])
  })

  it('removes a name that is there, and does not fail for one that is a folder or is not there', () => {
    const dir = folder()
    writeFileSync(join(dir, 'a'), 'x')
    mkdirSync(join(dir, 'd'))
    removeDropEntry(join(dir, 'a'))
    removeDropEntry(join(dir, 'd'))
    removeDropEntry(join(dir, 'nothing'))
    assert.deepEqual(readdirSync(dir), ['d'])
  })
})

describe('the hook of a session of the team\'s user', () => {
  const asDeps = (dir: string, name: string): HookDeps => ({
    p: paths(dir, join(dir, 'drop')),
    config,
    now: NOW,
    identity: { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions },
    spawnRefresh: () => undefined,
    spawnCheckpoint: () => undefined,
    spawnMoveRefused: () => undefined,
  })

  it('writes nothing in the harness\'s stores, and goes through every event without failing, though the stores are closed to it', { skip: process.getuid?.() === 0 }, () => {
    const dir = folder()
    mkdirSync(join(dir, 'cache'), { recursive: true })
    chmodSync(join(dir, 'cache'), 0o500)
    const opened = { tool_name: 'Bash', tool_input: { command: 'gh pr create --fill' }, tool_response: { stdout: 'https://github.com/acme/app/pull/42' } }
    handleHook('PostToolUse', opened, asDeps(dir, 'SWE1'))
    chmodSync(join(dir, 'cache'), 0o700)
    for (const event of ['SessionStart', 'UserPromptSubmit', 'PostToolUse', 'Notification', 'Stop'])
      assert.doesNotThrow(() => handleHook(event, { tool_name: 'Read', tool_input: {}, stop_hook_active: false }, asDeps(dir, 'SWE1')), event)
    assert.equal(existsSync(join(dir, 'cache', 'heartbeats')), false)
    assert.equal(existsSync(join(dir, 'log', 'pr-authors.jsonl')), false, 'the pull request it opened is not recorded by it')
  })
})

describe('the files the harness makes in its state folder', () => {
  it('are written by the owner and read by the group, whatever the umask of the process', () => {
    const dir = folder()
    const before = process.umask(0o077)
    try {
      writeJson(join(dir, 'a.json'), { a: 1 })
      appendLine(join(dir, 'b.log'), 'x')
    } finally {
      process.umask(before)
    }
    assert.equal(statSync(join(dir, 'a.json')).mode & 0o777, 0o640)
    assert.equal(statSync(join(dir, 'b.log')).mode & 0o777, 0o640)
  })
})

describe('what is removed in the tree of a team\'s user', () => {
  it('is removed by a program run as that user, and by this process for a session that has none', () => {
    const seen: string[][] = []
    const run = (command: string, args: readonly string[]) => {
      seen.push([command, ...args])
      return { status: 0, stdout: '', stderr: '' }
    }
    const root = folder()
    const leftover = join(root, 'app-1')
    mkdirSync(leftover)
    writeFileSync(join(leftover, 'file'), 'x')
    assert.equal(gitWorktrees(run, undefined, true).removeLeftover(leftover), true)
    assert.deepEqual(seen, [['rm', '-rf', '--', leftover]])
    assert.ok(existsSync(leftover), 'this process did not remove it')
    assert.equal(gitWorktrees(run).removeLeftover(leftover), true)
    assert.equal(existsSync(leftover), false)
  })

  it('removes the scratch folders of a session as that user too', () => {
    const seen: string[][] = []
    const run = (command: string, args: readonly string[]) => {
      seen.push([command, ...args])
      return { status: 0, stdout: '', stderr: '' }
    }
    const root = folder()
    mkdirSync(join(root, 'app-5-mutants'))
    assert.deepEqual(gitWorktrees(run, undefined, true).removeScratch(join(root, 'app-5')), [join(root, 'app-5-mutants')])
    assert.deepEqual(seen, [['rm', '-rf', '--', join(root, 'app-5-mutants')]])
  })

  it('names each folder of the scratch that the remover is given, and leaves the one it fails on', () => {
    const root = folder()
    mkdirSync(join(root, 'app-4'))
    mkdirSync(join(root, 'app-4-mutants'))
    const asked: string[] = []
    const removed = removeScratch(join(root, 'app-4'), (found) => {
      asked.push(found)
      if (found.endsWith('mutants')) throw new Error('refused')
    })
    assert.deepEqual(asked.sort(), [join(root, 'app-4'), join(root, 'app-4-mutants')])
    assert.deepEqual(removed, [join(root, 'app-4')])
  })
})
