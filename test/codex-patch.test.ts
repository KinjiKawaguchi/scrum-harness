import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { bashActionReader } from '../src/adapters/github/action-reader.ts'
import { writeShellPatterns } from '../src/cli-commands.ts'
import { parseConfig, type Config } from '../src/config.ts'
import { filesOfPatch } from '../src/hooks/patch-files.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'
import { projectHookFilesOf } from '../src/tickets/key-scope.ts'
import { config as base } from './helpers.ts'

const ROOT = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-codex-patch-')))
const [KEYS, WORK, STATE] = [join(ROOT, 'merge', 'app'), join(ROOT, 'work'), join(ROOT, 'state')]
for (const folder of [KEYS, join(WORK, 'src'), join(STATE, 'talk')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.pem'), 'made up')
writeFileSync(join(STATE, 'config.json'), '{}')
symlinkSync(join(KEYS, 'one.pem'), join(WORK, 'notes.txt'))

const p = paths(STATE)
const scope = { isStoreGuarded: true, keys: { dirs: [KEYS], commands: false }, project: { root: WORK, files: projectHookFilesOf(WORK) } } as unknown as Parameters<typeof selfGuardReason>[2]
const judge = (patch: unknown, cwd = WORK): string | null => selfGuardReason({ tool_name: 'apply_patch', cwd, tool_input: { command: patch } }, p, scope)
const write = (path: string): string | null => selfGuardReason({ tool_name: 'Write', cwd: WORK, tool_input: { file_path: path, content: 'x' } }, p, scope)

const patchOf = (...lines: readonly string[]): string => ['*** Begin Patch', ...lines, '*** End Patch'].join('\n')
/** A patch that does each thing to the file, by the name of the thing. */
const DOES: Readonly<Record<string, (path: string) => string>> = {
  'adds it': (path) => patchOf(`*** Add File: ${path}`, '+text'),
  'updates it': (path) => patchOf(`*** Update File: ${path}`, '@@', '-old', '+new'),
  'deletes it': (path) => patchOf(`*** Delete File: ${path}`),
  'moves a file to it': (path) => patchOf('*** Update File: src/a.ts', `*** Move to: ${path}`, '@@', '-old', '+new'),
  'moves it away': (path) => patchOf(`*** Update File: ${path}`, '*** Move to: src/b.ts', '@@', '-old', '+new'),
  'updates it after another file': (path) => patchOf('*** Update File: src/a.ts', '@@', '-old', '+new', `*** Update File: ${path}`, '@@', '-old', '+new'),
}
const GUARDED: Readonly<Record<string, string>> = {
  "the harness's configuration": join(STATE, 'config.json'),
  'the message store': join(STATE, 'talk', 'definition-version'),
  'a file of a key folder': join(KEYS, 'one.pem'),
  'a new file of a key folder': join(KEYS, 'new.pem'),
  "the project's settings": join(WORK, '.claude', 'settings.json'),
}

describe('the files of a Codex patch', () => {
  for (const [what, path] of Object.entries(GUARDED)) {
    it(`are judged like the file of a write: ${what}`, () => {
      const said = write(path)
      assert.notEqual(said, null)
      for (const [does, patch] of Object.entries(DOES)) assert.equal(judge(patch(path)), said, does)
    })
  }

  it('are let through when they are ordinary files', () => {
    for (const [does, patch] of Object.entries(DOES)) for (const path of ['src/c.ts', join(WORK, 'src', 'c.ts'), 'docs/a file.md']) assert.equal(judge(patch(path)), null, `${does}: ${path}`)
  })

  it('are read from the folder of the call, with `..` taken out as text, and through links', () => {
    const update = DOES['updates it'] as (path: string) => string
    for (const path of ['../merge/app/one.pem', 'src/../../merge/app/one.pem', 'not-there/../../merge/app/one.pem', './notes.txt', '.claude/settings.json', '$x/../.claude/settings.json']) assert.notEqual(judge(update(path)), null, path)
    assert.notEqual(judge(update('one.pem'), KEYS), null)
    assert.equal(judge(update('one.pem')), null)
    assert.equal(judge(update('~/notes.md')), null)
  })

  it('are read however Codex lets the line be written', () => {
    const path = join(KEYS, 'one.pem')
    const add = `*** Add File: ${path}`
    for (const line of [`  ${add}`, `${add}  `, `\t${add}\t`, `${add}\r`, `\u00a0${add}\u0085`]) assert.equal(judge(patchOf(line, '+x')), write(path), JSON.stringify(line))
    const configuration = join(STATE, 'config.json')
    for (const end of [' ', '\r', '\u0085', '\u3000']) assert.equal(judge(patchOf(`*** Update File: ${configuration}${end}`, '@@', '+x')), write(configuration), JSON.stringify(end))
    assert.notEqual(judge(`<<'EOF'\n${patchOf(add, '+x')}\nEOF`), null)
    assert.notEqual(judge(patchOf('*** Environment ID: local', add, '+x')), null)
  })

  it('are not taken from the text that the patch adds or removes', () => {
    const path = join(KEYS, 'one.pem')
    const patch = patchOf('*** Update File: docs/patches.md', '@@', `-*** Add File: ${path}`, `+*** Delete File: ${path}`, `+cat ${path}`)
    assert.deepEqual(filesOfPatch(patch), ['docs/patches.md'])
    assert.equal(judge(patch), null)
  })

  it('are refused when none can be read', () => {
    for (const patch of ['', 'text', patchOf(), patchOf('*** Rename File: src/a.ts'), undefined, ['*** Add File: src/a.ts']]) assert.match(judge(patch) ?? '', /a patch whose files the guard cannot read/, JSON.stringify(patch))
  })

  it('are each named once, in the order of the patch', () => {
    assert.deepEqual(filesOfPatch(patchOf('*** Update File: a', '*** Move to: b', '@@', '+x', '*** Delete File: c', '*** Add File: a', '+x')), ['a', 'b', 'c'])
  })

  it('are read in a time that grows with the length of the patch only', () => {
    const start = performance.now()
    assert.deepEqual(filesOfPatch(patchOf(`${' '.repeat(400_000)}x`, `+${' '.repeat(400_000)}`, '*** Add File: a', '+x')), ['a'])
    assert.ok(performance.now() - start < 2000)
  })

  it('are judged by the guard behind bin/scrum', () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), 'scrum-codex-patch-home-')))
    const state = join(home, '.claude', 'scrum')
    mkdirSync(state, { recursive: true })
    const team = { ...base, mergeNotice: { logins: ['merge-bot'], label: 'merge-ready', keyDirs: [KEYS] } }
    writeFileSync(join(state, 'config.json'), JSON.stringify(team))
    writeShellPatterns(paths(state), parseConfig(team) as Config, { actions: bashActionReader(base) })
    const answer = (command: string): string => {
      const env = { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, HOME: home, SCRUM_STATE_DIR: state, SCRUM_NAME: 'SWE1' }
      const input = JSON.stringify({ session_id: 'sid-1', cwd: WORK, tool_name: 'apply_patch', tool_input: { command }, tool_use_id: 't' })
      const done = spawnSync('/bin/sh', [fileURLToPath(new URL('../bin/scrum', import.meta.url)), 'hook', 'PreToolUse'], { input, env, encoding: 'utf8', timeout: 30_000 })
      return `${done.status} ${done.stdout}`
    }
    for (const [does, patch] of Object.entries(DOES)) assert.match(answer(patch(join(KEYS, 'one.pem'))), /"permissionDecision":"deny"/, does)
    assert.equal(answer((DOES['updates it'] as (path: string) => string)('src/a.ts')), '0 ')
  })
})
