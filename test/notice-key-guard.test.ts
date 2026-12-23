import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { parseConfig, type Config } from '../src/config.ts'
import { handleHook, type HookDeps } from '../src/hooks/handlers.ts'
import { fakePorts } from './fake-ports.ts'
import { parseMergeNotice } from '../src/notices/config.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { keyScopeOf, noticeKeyDirsOf, noticeKeyScopeOf } from '../src/tickets/key-scope.ts'
import { paths } from '../src/store.ts'
import { config as base } from './helpers.ts'

const ROOT = mkdtempSync(join(tmpdir(), 'scrum-noticekey-'))
const KEYS = join(ROOT, 'merge', 'app')
mkdirSync(KEYS, { recursive: true })
writeFileSync(join(KEYS, 'merge-notice.pem'), 'private')
symlinkSync(join(KEYS, 'merge-notice.pem'), join(ROOT, 'innocent.txt'))
const notice = { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] }
const config = parseConfig({ ...base, mergeNotice: notice }) as Config
const scope = noticeKeyScopeOf(config)
const p = paths(mkdtempSync(join(tmpdir(), 'scrum-noticekey-store-')))
const bash = (command: string) => selfGuardReason({ tool_name: 'Bash', tool_input: { command } }, p, { isStoreGuarded: true, keys: scope })
const tool = (name: string, path: string) => selfGuardReason({ tool_name: name, tool_input: { file_path: path } }, p, { isStoreGuarded: true, keys: scope })

describe('mergeNotice.keyDirs: the folders of the key the merge train comments with', () => {
  it('is read as a list of absolute paths, with the trailing slash taken off and repeats dropped', () => {
    assert.deepEqual(parseMergeNotice({ ...notice, keyDirs: ['/a/b/', '/a/b', '~/c'] })?.keyDirs, ['/a/b', '~/c'])
  })

  it('leaves the section unreadable when keyDirs is not such a list, so a folder meant to be guarded is not dropped without a word', () => {
    for (const bad of ['/a/b', [''], ['relative/dir'], ['/'], ['~'], ['/a/../b'], [1], ['/a\0b']]) {
      assert.equal(parseMergeNotice({ ...notice, keyDirs: bad }), undefined, JSON.stringify(bad))
    }
  })

  it('has no keyDirs when the section names none', () => {
    assert.equal(parseMergeNotice({ logins: ['x'], label: 'l' })?.keyDirs, undefined)
    assert.equal(noticeKeyScopeOf(parseConfig({ ...base, mergeNotice: { logins: ['x'], label: 'l' } }) as Config), null)
  })

  it('takes ~/ from the home folder', () => {
    const own = parseConfig({ ...base, mergeNotice: { ...notice, keyDirs: ['~/merge-train/app'] } }) as Config
    assert.deepEqual(noticeKeyDirsOf(own), [join(homedir(), 'merge-train/app')])
  })
})

describe("what a member's session is kept from on account of the merge train's key", () => {
  it('refuses a read or a change of the key file or its folder, by any tool and in any form', () => {
    for (const name of ['Read', 'Edit', 'Write', 'Grep', 'Glob']) assert.notEqual(tool(name, join(KEYS, 'merge-notice.pem')), null, name)
    assert.notEqual(tool('Read', join(ROOT, 'innocent.txt')), null, 'a link to the key')
    for (const command of [`cat ${KEYS}/merge-notice.pem`, `ls ${KEYS}`, `head -c 9 ${KEYS}/*`, `cp ${KEYS}/merge-notice.pem /tmp/x`, `cd ${KEYS} && cat merge-notice.pem`, `cat ${ROOT}/innocent.txt`, `grep -r BEGIN ${ROOT}/merge`]) {
      assert.notEqual(bash(command), null, command)
    }
  })

  it('refuses a Grep of a folder that holds the key folder, by any way to write it, and leaves one of another folder alone', () => {
    const work = join(ROOT, 'work')
    mkdirSync(join(work, 'src'), { recursive: true })
    symlinkSync(join(ROOT, 'merge'), join(work, 'link'))
    const grep = (path: string | undefined, cwd: string = work, dirs: readonly string[] = [KEYS]) => selfGuardReason({ tool_name: 'Grep', cwd, tool_input: { pattern: 'x', ...(path === undefined ? {} : { path }) } }, p, { isStoreGuarded: true, keys: { dirs, launchers: [], isPathsOnly: true } })
    for (const path of ['/', ROOT, dirname(KEYS), KEYS, '..', '../merge', '../merge/app', 'link', 'src/../..']) assert.notEqual(grep(path), null, path)
    for (const path of ['~', '~/merge-train', '~/merge-train/app']) assert.notEqual(grep(path, work, [join(homedir(), 'merge-train', 'app')]), null, path)
    for (const cwd of [ROOT, KEYS, join(KEYS, 'sub')]) for (const path of [undefined, '', '.']) assert.notEqual(grep(path, cwd), null, `${path} in ${cwd}`)
    for (const path of [undefined, '', '.', 'src', work, `${dirname(KEYS)}-other`]) assert.equal(grep(path), null, `${path}`)
    for (const path of [dirname(KEYS), KEYS]) assert.notEqual(grep(path, work, [join(work, 'link', 'app')]), null, `${path}, with a key folder that is named through a link`)
    assert.equal(selfGuardReason({ tool_name: 'Glob', cwd: work, tool_input: { pattern: '*', path: ROOT } }, p, { isStoreGuarded: true, keys: scope }), null, 'Glob prints names only')
  })

  it('refuses a file of the key folder that a tool is given from the home folder or from the folder the session is in', () => {
    const work = join(ROOT, 'work')
    mkdirSync(work, { recursive: true })
    const given = (name: string, path: string, dirs: readonly string[]) => selfGuardReason({ tool_name: name, cwd: work, tool_input: { file_path: path } }, p, { isStoreGuarded: true, keys: { dirs, launchers: [], isPathsOnly: true } })
    for (const name of ['Read', 'Edit', 'Write']) {
      assert.notEqual(given(name, '~/merge-train/app/one.pem', [join(homedir(), 'merge-train', 'app')]), null, name)
      assert.notEqual(given(name, '../merge/app/merge-notice.pem', [KEYS]), null, name)
      assert.equal(given(name, '~/merge-train/other/one.txt', [join(homedir(), 'merge-train', 'app')]), null, name)
      assert.equal(given(name, 'src/a.ts', [KEYS]), null, name)
    }
  })

  it('does not refuse what is elsewhere, and the Worker commands are not the concern of this scope', () => {
    assert.equal(tool('Read', join(ROOT, 'other.txt')), null)
    assert.equal(bash(`cat ${ROOT}/other.txt`), null)
    assert.equal(bash('agency agent-key list'), null)
    assert.equal(bash('bin/scrum epic-team key --machine desk'), null)
  })

  it('is also in the scope of a ticket session, which keeps the Worker commands as well', () => {
    const ticket = keyScopeOf(config, join(ROOT, 'home'))
    assert.ok(ticket.dirs.includes(KEYS))
    assert.notEqual(selfGuardReason({ tool_name: 'Bash', tool_input: { command: `cat ${KEYS}/merge-notice.pem` } }, p, { isStoreGuarded: true, keys: ticket }), null)
    assert.notEqual(selfGuardReason({ tool_name: 'Bash', tool_input: { command: 'agency agent-key list' } }, p, { isStoreGuarded: true, keys: ticket }), null)
  })
})

describe("the merge train's key in the PreToolUse hook", () => {
  const own = parseConfig({ ...base, techlead: 'Lead', members: [], mergeNotice: notice }) as Config
  const deps = (name: string | null, using: Config = own): HookDeps => ({
    p, config: using, now: new Date(), identity: name === null ? null : { sessionId: `sid-${name}`, name, pid: null },
    ports: { actions: fakePorts().actions, code: fakePorts().code, sessions: fakePorts().sessions }, spawnRefresh: () => undefined, spawnMoveRefused: () => undefined, spawnCheckpoint: () => undefined,
  })
  const decision = (result: ReturnType<typeof handleHook>): string | undefined => (result.stdout as { hookSpecificOutput?: { permissionDecision?: string } } | undefined)?.hookSpecificOutput?.permissionDecision
  const call = (command: string) => ({ tool_name: 'Bash', tool_input: { command } })

  it("keeps an agent of the team from the key, and leaves a session outside the team and a team with no keyDirs alone", () => {
    assert.equal(decision(handleHook('PreToolUse', call(`cat ${KEYS}/merge-notice.pem`), deps('Lead'))), 'deny')
    assert.equal(decision(handleHook('PreToolUse', { tool_name: 'Read', tool_input: { file_path: `${KEYS}/merge-notice.pem` } }, deps('Lead'))), 'deny')
    assert.equal(decision(handleHook('PreToolUse', call('ls'), deps('Lead'))), undefined)
    assert.equal(decision(handleHook('PreToolUse', call(`cat ${KEYS}/merge-notice.pem`), deps('Stranger'))), undefined)
    assert.equal(decision(handleHook('PreToolUse', call(`cat ${KEYS}/merge-notice.pem`), deps(null))), undefined)
    const without = parseConfig({ ...base, techlead: 'Lead', members: [], mergeNotice: { logins: ['merge-bot'], label: 'merge-ready' } }) as Config
    assert.equal(decision(handleHook('PreToolUse', call(`cat ${KEYS}/merge-notice.pem`), deps('Lead', without))), undefined)
  })
})
