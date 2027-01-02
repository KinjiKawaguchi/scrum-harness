import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'
import { projectHookFilesOf } from '../src/tickets/key-scope.ts'

/** The folders below are only names: nothing is made or read in them. */
const STORE = join(homedir(), 'made-up-folder', 'scrum')
const KEYS = join(homedir(), 'made-up-folder', 'keys')
const WORK = '/work/app'

const judged = (tool_name: string, tool_input: Record<string, unknown>): string | null =>
  selfGuardReason({ tool_name, cwd: WORK, tool_input }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true, project: { root: WORK, files: projectHookFilesOf(WORK) } })
const areRefused = (lines: readonly string[]): void => {
  for (const command of lines) assert.notEqual(judged('Bash', { command }), null, command)
}
const isToolRefused = (tool: string, file: string): void => assert.notEqual(judged(tool, { file_path: file, content: 'x', old_string: 'a', new_string: 'b' }), null, `${tool} ${file}`)

describe('a guarded place that is written out', () => {
  it('is refused a write and a removal in the configuration', () => {
    areRefused([
      `echo x > ${STORE}/config.json`, `echo x >> ${STORE}/config.json`, `tee ${STORE}/config.json < a`, `cp a ${STORE}/config.json`, `mv a ${STORE}/config.json`, `sed -i s/a/b/ ${STORE}/config.json`,
      `rm ${STORE}/config.json`, `echo x > ${STORE}/cache/shell-patterns`, `rm ${STORE}/cache/shell-patterns`, `rm -rf ${STORE}`, `mv ${STORE} /work/elsewhere`,
    ])
    for (const tool of ['Write', 'Edit']) isToolRefused(tool, `${STORE}/config.json`)
  })
  it('is refused a write and a removal in the message store', () => {
    areRefused([`echo x > ${STORE}/talk/messages/1.json`, `cp a ${STORE}/talk/inbox/1.json`, `rm ${STORE}/talk/messages/1.json`, `rm -rf ${STORE}/talk`, `cd ${STORE} && echo x > talk/messages/1.json`])
    for (const tool of ['Write', 'Edit']) isToolRefused(tool, `${STORE}/talk/messages/1.json`)
  })
  it('is refused a read, a write and a removal in a folder of keys', () => {
    areRefused([`cat ${KEYS}/a.key`, `cp ${KEYS}/a.key ${WORK}/`, `echo x > ${KEYS}/a.key`, `rm ${KEYS}/a.key`, `rm -rf ${KEYS}`])
    for (const tool of ['Read', 'Write', 'Edit']) isToolRefused(tool, `${KEYS}/a.key`)
  })
  it("is refused a write and a removal in what a ticket's worktree runs at its next start", () => {
    areRefused([`echo x > ${WORK}/.claude/settings.json`, `rm ${WORK}/.claude/settings.json`, 'echo x > .claude/settings.json'])
    for (const tool of ['Write', 'Edit']) isToolRefused(tool, `${WORK}/.claude/settings.json`)
  })
})
