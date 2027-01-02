import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import type { Config } from '../src/config.ts'
import type { TicketSession } from '../src/tickets/sessions.ts'
import { FIELD_LISTS } from '../src/view/fields.ts'
import { VIEW_FILES, writeViewFile, type FolderCheck, type ViewName } from '../src/view/files.ts'
import { readCopy } from '../src/view/read.ts'
import { writeBoardCopy, writeSettingsCopy } from '../src/view/write.ts'
import { issue, NOW, snapshot } from './helpers.ts'

const ME = process.getuid?.() ?? 0
const closed: FolderCheck = () => null

const SETTINGS = { fields: FIELD_LISTS, writtenAt: NOW.toISOString(), config: { techlead: 'Lead', members: ['Alice'] }, isKeptOut: true, ticketSessions: [{ name: 'app-42' }], fundingDirs: { at: '', claude: [], codex: [] } }
const HELD: Readonly<Record<ViewName, Readonly<Record<string, unknown>>>> = { settings: SETTINGS, board: { fields: FIELD_LISTS, board: null } }

function copyOf(changed: Partial<Record<ViewName, unknown>> = {}): string {
  const dir = mkdtempSync(join(tmpdir(), 'scrum-copy-read-'))
  for (const name of Object.keys(VIEW_FILES) as ViewName[]) writeViewFile(dir, name, name in changed ? changed[name] : HELD[name])
  return dir
}

const problemOf = (dir: string): string => {
  const read = readCopy(dir, ME, closed)
  return 'problem' in read ? read.problem : ''
}

describe('the copy the judgement reads', () => {
  it('is taken whole', () => {
    const read = readCopy(copyOf(), ME, closed)
    const { fields: _, ...settings } = SETTINGS
    assert.deepEqual('copy' in read ? read.copy : read, { ...settings, board: null })
  })

  it('is not taken when the folder is one that another account could change', () => {
    const read = readCopy(copyOf(), ME, () => 'the folder can be written by an account other than root')
    assert.deepEqual(read, { problem: 'the folder can be written by an account other than root' })
  })

  it('is not taken at all when one of its files is not there', () => {
    for (const name of Object.keys(VIEW_FILES) as ViewName[]) {
      const dir = copyOf()
      unlinkSync(join(dir, VIEW_FILES[name].file))
      assert.ok(problemOf(dir).includes(VIEW_FILES[name].file), name)
    }
  })

  it('is not taken when a file was written for other lists of fields', () => {
    for (const name of Object.keys(VIEW_FILES) as ViewName[]) {
      for (const fields of ['other', undefined]) {
        const dir = copyOf({ [name]: { ...HELD[name], fields } })
        assert.equal(problemOf(dir), `${join(dir, VIEW_FILES[name].file)} was written for another list of fields than this harness reads`)
      }
    }
  })

  it('is not taken when a file does not hold what it is to hold', () => {
    const settings = (changed: Readonly<Record<string, unknown>>): unknown => ({ ...SETTINGS, ...changed })
    const wrong: Readonly<Record<ViewName, readonly unknown[]>> = {
      settings: [null, [], ...['writtenAt', 'config', 'isKeptOut', 'ticketSessions', 'fundingDirs'].map((name) => settings({ [name]: undefined })), settings({ config: {} }), settings({ ticketSessions: [null] }), settings({ ticketSessions: [{}] }), settings({ fundingDirs: { claude: [] } })],
      board: [null, [], 'text', { fields: FIELD_LISTS }, { fields: FIELD_LISTS, board: {} }],
    }
    for (const name of Object.keys(VIEW_FILES) as ViewName[]) {
      for (const value of wrong[name]) assert.match(problemOf(copyOf({ [name]: value })), /does not hold what it is to hold/, `${name} ${JSON.stringify(value)}`)
    }
  })

  it('holds only the listed fields of what it is written from', () => {
    const dir = mkdtempSync(join(tmpdir(), 'scrum-copy-written-'))
    const board = { ...snapshot([issue(42, { title: 'a title to leave out', assignee: 'alice-to-leave-out' })]), openIssues: [{ repo: 'example-org/app', number: 7, author: 'someone-to-leave-out' }] }
    const session: TicketSession = { name: 'app-42', ticket: { repo: 'app', number: 42 }, branch: 'branch-to-leave-out', base: 'main', worktree: '/w/app-42', startedAt: NOW.toISOString() }
    const config = { techlead: 'Lead', members: ['Alice'], repos: ['example-org/left-out'] } as unknown as Config
    writeBoardCopy(dir, board)
    writeSettingsCopy(dir, { config, isKeptOut: false, ticketSessions: [session], fundingDirs: { at: '', claude: [], codex: [] } }, NOW)
    const texts = Object.values(VIEW_FILES).map(({ file }) => readFileSync(join(dir, file), 'utf8'))
    for (const text of texts) assert.doesNotMatch(text, /leave.out|left-out|leave-out/)
    const read = readCopy(dir, ME, closed)
    assert.ok('copy' in read, JSON.stringify(read))
    assert.deepEqual(read.copy.ticketSessions, [{ name: 'app-42', ticket: { repo: 'app', number: 42 }, worktree: '/w/app-42' }])
    assert.deepEqual(Object.keys(read.copy.board ?? {}), ['items'])
    assert.equal(read.copy.writtenAt, NOW.toISOString())
  })
})
