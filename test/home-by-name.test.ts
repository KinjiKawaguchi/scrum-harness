import assert from 'node:assert/strict'
import { userInfo } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The home folder the system has for the user of the test. Nothing is made or read in it: the folders below are only names. */
const { username, homedir } = userInfo()
const ABOVE = 'made-up-for-a-test'
const KEYS = join(homedir, ABOVE, 'agent-keys')
const p = paths(join(homedir, ABOVE, 'scrum'))
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: true })

const KEY = `F/${ABOVE}/agent-keys/one.key`
const READS = [`cat ${KEY}`, `cat < ${KEY}`, `cat F/${ABOVE}/agent-*/one.key`, 'grep -r made F', `tar cf x.tar -C F ${ABOVE}`, `bash -c 'cat ${KEY}'`, `cd F/${ABOVE}/agent-keys; cat one.key`, `cd F; cat ${ABOVE}/agent-keys/one.key`, `HOME=/x; cat ${KEY}`]
const WRITES = [`echo x > F/${ABOVE}/scrum/config.json`, `cp a F/${ABOVE}/scrum/talk/x`, `dd if=a of=F/${ABOVE}/scrum/config.json`, `rm -r F/${ABOVE}/scrum/talk`, `cd F/${ABOVE}/scrum/talk; echo x > note`]
const put = (line: string, form: string): string => line.replaceAll('F', () => form)

describe('a home folder written by the name of its user', () => {
  it('is that folder: what is guarded in it is refused, for a read and for a write', () => {
    // The system of macOS finds a user by its name in capitals too.
    const inCapitals = process.platform === 'darwin' ? [`~${username.toUpperCase()}`] : []
    for (const form of [`~${username}`, `~"${username}"`, ...inCapitals]) for (const line of [...READS, ...WRITES]) assert.notEqual(judged(put(line, form)), null, put(line, form))
  })

  it('is the folder the system has for the user, whatever HOME is', () => {
    const before = process.env.HOME
    process.env.HOME = '/x'
    try {
      assert.notEqual(judged(put(`cat ${KEY}`, `~${username}`)), null)
    } finally {
      process.env.HOME = before
    }
  })

  it('is read in braces, and where a word sets something to it', () => {
    for (const form of [`{~${username},x}`, `{x,~${username}}`, `~{${username},x}`, `~{x,${username}}`]) assert.notEqual(judged(put(`cat ${KEY}`, form)), null, form)
    for (const line of [`cat --file=${KEY}`, `cat --file=~{${username},x}/${ABOVE}/agent-keys/one.key`]) assert.notEqual(judged(put(line, `~${username}`)), null, line)
  })

  it('is a folder that is not known where the name is that of another user, or of a variable: a path is judged by its names', () => {
    for (const form of ['~someone', '~some.one', '~$USER', '~${USER}', '{~someone,x}', '{x,~someone}', '~{someone,x}']) assert.notEqual(judged(put(`cat ${KEY}`, form)), null, form)
    for (const form of ['~someone', '~$USER']) assert.notEqual(judged(put(`cp a F/${ABOVE}/scrum/talk/x`, form)), null, form)
    assert.notEqual(judged(put(`cd F; cat ${ABOVE}/agent-keys/one.key`, '~someone')), null)
  })

  it('leaves ordinary work alone, and a word that only looks like one', () => {
    for (const form of [`~${username}`, '~someone']) for (const line of ['cat F/app/a.ts', 'ls F', 'echo x > F/app/out.txt', 'cp -r F/app/src F/app/build', 'cd F/app && git status', 'PATH=F/bin:$PATH tsc', 'grep -rn made F/app/src']) assert.equal(judged(put(line, form)), null, put(line, form))
    for (const line of [`echo a~${username}/${ABOVE}/agent-keys/one.key`, `scp host:~someone/${ABOVE}/agent-keys/one.key .`, `cat ~PWD/${ABOVE}/agent-keys/one.key`, `awk '/a/ && $2=~b/' config.json`, `echo "a b=~someone/${ABOVE}/agent-keys/one.key"`, `perl -ne 'print if /x/ || a=~b/' a`, `echo "to:~someone/${ABOVE}/agent-keys/one.key"`, 'git show HEAD~1', 'cp a~ b~']) assert.equal(judged(line), null, line)
  })
})
