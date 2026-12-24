import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import type { Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { prOwnerReason } from '../src/hooks/pr-owner-guard.ts'
import { ownerOf } from '../src/notices/gave-up.ts'
import { paths, type Paths } from '../src/store.ts'
import { fakePorts } from './fake-ports.ts'
import { config as base, NOW } from './helpers.ts'

const config: Config = { ...base, mergeNotice: { logins: ['train'], ids: [], label: 'merge-ready' } }
const run = (command: string, over: { name?: string | null; cfg?: Config; cwd?: string; tool?: string } = {}) =>
  prOwnerReason({ tool_name: over.tool ?? 'Bash', tool_input: { command }, ...(over.cwd === undefined ? {} : { cwd: over.cwd }) }, over.cfg ?? config, over.name === undefined ? 'SWE1' : over.name)
const LINE = 'Owner of this change: SWE1'

describe('the owner line of a member\'s pull request', () => {
  let dir: string
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'scrum-prowner-'))
    writeFileSync(join(dir, 'ok.md'), `${LINE}\n\nWhy\n`)
    writeFileSync(join(dir, 'other.md'), 'Owner of this change: SWE2\n')
    writeFileSync(join(dir, 'second.md'), `Why\n${LINE}\n`)
  })

  it('lets through a body whose first line is the line with the session\'s own name, in each form the body can be given in', () => {
    const forms = [
      `gh pr create --title t --body "${LINE}\n\nWhy"`,
      `gh pr create --title t --body="${LINE}"`,
      `gh pr create --title t -b "${LINE}"`,
      `gh pr create --title t -b"${LINE}"`,
      `gh pr create --title t --body "$(cat <<'EOF'\n${LINE}\n\nWhy\nEOF\n)"`,
      `gh pr create --title t --body "$(cat <<EOF\n${LINE}\nEOF\n)"`,
      `gh pr create --title t --body-file ${dir}/ok.md`,
      `gh pr create --title t --body-file=${dir}/ok.md`,
      `gh pr create --title t -F ${dir}/ok.md`,
      `gh pr edit 5 --body "${LINE}"`,
      `gh pr edit 5 --body-file ${dir}/ok.md`,
    ]
    for (const form of forms) assert.equal(run(form), null, form)
    assert.equal(run('gh pr create --title t --body-file ok.md', { cwd: dir }), null, 'a relative path is read against the hook\'s directory')
  })

  it('reads the program under any spelling of its name where the disk counts the spellings as one name', () => {
    const real = process.platform
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin' })
      for (const command of ['GH pr create --title t', '/usr/bin/Gh pr create --title t --body "Why"']) assert.notEqual(run(command), null, command)
      Object.defineProperty(process, 'platform', { value: 'linux' })
      assert.equal(run('GH pr create --title t'), null)
    } finally {
      Object.defineProperty(process, 'platform', { value: real })
    }
  })

  it('refuses a body whose first line is not that line: another name, the line second, a blank line first, no line', () => {
    const bodies = ['Owner of this change: SWE2', `Why\n${LINE}`, `\n${LINE}`, 'Why', '', 'Owner of this change: swe1', `${LINE} extra`]
    for (const body of bodies) assert.match(run(`gh pr create --title t --body "${body}"`) ?? '', /must start with the line "Owner of this change: SWE1"/, JSON.stringify(body))
    assert.match(run(`gh pr create --body-file ${dir}/other.md`) ?? '', /must start with the line/)
    assert.match(run(`gh pr create --body-file ${dir}/second.md`) ?? '', /must start with the line/)
    assert.match(run(`gh pr edit 5 --body "Why"`) ?? '', /must start with the line/)
  })

  it('refuses a create that has no body to carry the line (--fill, a template, nothing)', () => {
    for (const command of ['gh pr create --fill', 'gh pr create --title t', 'gh pr create --web', 'gh pr create --fill-first --draft']) assert.match(run(command) ?? '', /no body to say it in/, command)
  })

  it('refuses a body that cannot be read from the command, and says to write a file first', () => {
    const unreadable = [
      'gh pr create --title t --body "$BODY"',
      'gh pr create --title t --body "$(make-body)"',
      'gh pr create --title t --body-file -',
      'gh pr create --title t --body-file "$FILE"',
      `gh pr create --title t --body-file ${dir}/missing.md`,
      `gh pr create --title t --body "$(cat <<'A'\nx\nA\n)$(cat <<'B'\ny\nB\n)"`,
    ]
    for (const command of unreadable) assert.match(run(command, { cwd: dir }) ?? '', /cannot be read from the command.*--body-file/, command)
  })

  it('does not guess which here-document is the body when there are two, and does not read a file named - or one that is too large', () => {
    const two = `gh pr create --title "$(cat <<'B'\nA title\nB\n)" --body "$(cat <<'A'\n${LINE}\nA\n)"`
    assert.match(run(two, { cwd: dir }) ?? '', /cannot be read from the command/)
    writeFileSync(join(dir, '-'), `${LINE}\n`)
    assert.match(run('gh pr create --title t --body-file -', { cwd: dir }) ?? '', /cannot be read from the command/, 'standard input')
    writeFileSync(join(dir, 'large.md'), `${LINE}\n${'x'.repeat(1_100_000)}`)
    assert.match(run('gh pr create --title t --body-file large.md', { cwd: dir }) ?? '', /cannot be read from the command/)
  })

  it('does not guess where a relative path is: with no directory given, or after a cd in the same command', () => {
    assert.match(run('gh pr create --title t --body-file ok.md') ?? '', /cannot be read from the command/)
    assert.match(run('cd /elsewhere && gh pr create --title t --body-file ok.md', { cwd: dir }) ?? '', /cannot be read from the command/)
    assert.equal(run(`cd /elsewhere && gh pr create --title t --body-file ${dir}/ok.md`, { cwd: dir }), null, 'an absolute path is the same after a cd')
  })

  it('does not hold an edit that leaves the body alone, nor a command that is not a pull request of gh', () => {
    for (const command of ['gh pr edit 5 --add-label merge-ready', 'gh pr edit 5 --title t', 'gh pr view 5', 'gh pr merge 5', 'git commit -m "gh pr create"', 'echo gh pr create --fill', 'gh issue create --body Why']) assert.equal(run(command), null, command)
  })

  it('judges each gh pr command of a compound command', () => {
    assert.equal(run(`gh pr create --body "${LINE}" && gh pr edit 6 --body "${LINE}"`), null)
    assert.match(run(`gh pr create --body "${LINE}" && gh pr edit 6 --body "Why"`) ?? '', /must start with the line/)
  })

  it('does not hold a call that only asks for its help text, alone or with other commands', () => {
    const help = [
      'gh pr create --help',
      'gh pr create --help | grep -i attach',
      'git status; gh pr create --help; gh pr edit --help; gh --version',
      'gh pr create --repo o/r --help',
      'gh pr create --title t --help',
      'gh pr create --title=t --help',
      'gh pr create --help --title t',
      'gh pr edit 5 --body Why --help',
      'gh pr create -b=x --help',
      'gh pr create --help -t --help',
    ]
    for (const command of help) assert.equal(run(command), null, command)
  })

  it('holds a call where `--help` may be the value of another option, or no option at all', () => {
    const made = [
      'gh pr create --title --help',
      'gh pr create -t --help',
      'gh pr create -dt --help',
      'gh pr create --body Why -t --help',
      'gh pr create --body --help',
      'gh pr create --draft --help',
      'gh pr create -- --help',
      'gh pr create -t t -- x --help',
      'gh pr create --help --help=false',
      'gh pr create -t --help --help',
      'gh pr create --title "--help"',
      'gh pr create --title t --body Why-help',
      'gh pr create --title "a --help"',
      'gh pr create --body="see --help"',
      'gh pr edit 5 --body --help',
      'gh pr edit 5 -b --help',
    ]
    for (const command of made) assert.notEqual(run(command), null, command)
  })

  it('holds a call with a word the shell fills in, which may be an option that takes `--help` as its value', () => {
    const filled = [
      'gh pr create "$A" --help',
      'gh pr create $A x --help',
      'gh pr create "$(next-option)" --help',
      'gh pr create {--title,} --help',
      'gh pr create --repo "$R" --help',
      'gh pr create --help $A',
    ]
    for (const command of filled) assert.notEqual(run(command), null, command)
  })

  it('judges the other calls of a line that also asks for help', () => {
    assert.match(run('gh pr create --help && gh pr create --title t --body Why') ?? '', /must start with the line/)
    assert.match(run('gh pr edit --help; gh pr edit 5 --body Why') ?? '', /must start with the line/)
  })

  it('holds only a member of a team that has a mergeNotice section, whatever the name of the tool that carries the command', () => {
    const bad = 'gh pr create --title t --body Why'
    assert.notEqual(run(bad), null)
    assert.equal(run(bad, { name: 'TechLead' }), null, 'the lead')
    assert.equal(run(bad, { name: 'app-42' }), null, 'a ticket session')
    assert.equal(run(bad, { name: null }), null)
    assert.equal(run(bad, { cfg: base }), null, 'a team with no mergeNotice')
    for (const tool of ['Monitor', 'mcp__shell__run']) assert.equal(run(bad, { tool }), run(bad), tool)
  })

  it('names the member it is told to name, and does not repeat the body', () => {
    const reason = run('gh pr create --title t --body "secret words here"', { name: 'SWE3' }) ?? ''
    assert.match(reason, /Owner of this change: SWE3/)
    assert.doesNotMatch(reason, /secret words/)
  })

  it('property: what it lets through is what the notice reads back as the session\'s own name', () => {
    for (const name of ['SWE1', 'SWE2', 'SWE3']) {
      for (const body of [`Owner of this change: ${name}`, `Owner of this change: ${name}\n\nWhy`, 'Owner of this change: SWE9', 'Why', `x\nOwner of this change: ${name}`]) {
        const accepted = run(`gh pr create --title t --body "${body}"`, { name }) === null
        assert.equal(accepted, ownerOf(body) === name, `${name} ${JSON.stringify(body)}`)
      }
    }
  })
})

describe('at PreToolUse', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-prowner-hook-')))
  })
  const deps = (name: string): HookDeps => ({
    p, config, now: NOW, identity: { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: bashActionReader(config), code: fakePorts().code, sessions: fakePorts().sessions },
    spawnRefresh: () => undefined, spawnCheckpoint: () => undefined, spawnMoveRefused: () => undefined,
  })
  const input = { session_id: 's', tool_name: 'Bash', tool_input: { command: 'gh pr create --title t --body Why' } }

  it('denies a member\'s pull request without the line, with the fix, and lets the lead\'s through', () => {
    const denied = JSON.stringify(handleHook('PreToolUse', input, deps('SWE1')).stdout ?? '')
    assert.match(denied, /"permissionDecision":"deny"/)
    assert.match(denied, /Owner of this change: SWE1/)
    assert.equal(handleHook('PreToolUse', input, deps('TechLead')).stdout, undefined)
  })
})
