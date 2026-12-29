import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { CODE_REASON, reasonForCode } from '../src/hooks/code-reasons.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths, type Paths } from '../src/store.ts'

const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command }, cwd: tmpdir() })
const NAMES = /names a file of the guard \(config\.json, applied-settings\.json, held-delegations\.json\) or the message store, and the guard cannot tell that it only reads it/
const CANNOT_TELL = /^the guard cannot tell that its code only reads files, nor that no word of the line stands for a file of the guard \(config\.json, applied-settings\.json, held-delegations\.json\) or the message store\. Read files with the Read tool instead$/

describe('the reason that is given for interpreter code that is refused for not being only a read', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-code-reason-')))
  })

  it('says a file of the guard is named where a word of the code spells one', () => {
    const spelled = [
      `python3 -c "open('/h/config.json','w')"`,
      `node -e "require('fs').renameSync('/tmp/x', '/h/talk/applied-settings.json')"`,
      `python3 -c "open('${p.dir}/talk/x','w')"`,
      `python3 -c "print('talk/messages', l)"`,
      `python3 -c "print('$SCRUM_STATE_DIR', l)"`,
      `python3 -c "print(open('/h/config.json').read(), l)"`,
    ]
    for (const command of spelled) assert.match(selfGuardReason(bash(command), p) ?? '', NAMES, command)
  })

  it('says only that the guard cannot tell where no word of the code spells one', () => {
    for (const command of [`python3 -I -c 'x=["y/y","m"]\nprint("\\n".join(l))\n'`, `python3 -I -c 'x=["y/y","m"]\nprint(x, l)\n'`]) {
      assert.match(selfGuardReason(bash(command), p) ?? '', CANNOT_TELL, command)
    }
  })

  it('compares the code with the names of the guard as the disk does', () => {
    const lowered = (name: string): string => name.toLowerCase()
    const same = (name: string): string => name
    const patterns = [/config\.json/]
    const code = (text: string): readonly string[] => ['python3', '-c', text]
    assert.equal(reasonForCode(code("open('/h/CONFIG.JSON','w')"), [], patterns, lowered), CODE_REASON)
    assert.notEqual(reasonForCode(code("open('/h/CONFIG.JSON','w')"), [], patterns, same), CODE_REASON)
    assert.equal(reasonForCode(code("open('/h/talk/x','w')"), ['TALK/x'], [], lowered), CODE_REASON)
    assert.equal(reasonForCode(code("open('/h/TALK/x','w')"), ['talk/x'], [], lowered), CODE_REASON)
    assert.notEqual(reasonForCode(code("open('/h/TALK/x','w')"), ['talk/x'], [], same), CODE_REASON)
    assert.equal(reasonForCode(code("open('/h/talk/x','w')"), ['talk/x'], [], same), CODE_REASON)
  })

  it('takes a name in capitals for the same name where the disk of the machine does', () => {
    const own = Object.getOwnPropertyDescriptor(process, 'platform') as PropertyDescriptor
    const command = `python3 -c "open('/h/CONFIG.JSON','w')"`
    try {
      Object.defineProperty(process, 'platform', { ...own, value: 'darwin' })
      assert.match(selfGuardReason(bash(command), p) ?? '', NAMES)
      Object.defineProperty(process, 'platform', { ...own, value: 'linux' })
      assert.doesNotMatch(selfGuardReason(bash(command), p) ?? '', NAMES)
    } finally {
      Object.defineProperty(process, 'platform', own)
    }
  })

  it('looks for a name in the code and not in the program or in a word that is no code', () => {
    const patterns = [/config\.json/]
    assert.notEqual(reasonForCode(['print("config.json")', '-c', 'x=1'], ['talk/x'], patterns), CODE_REASON)
    assert.notEqual(reasonForCode(['python3', 'config.json'], ['talk/x'], patterns), CODE_REASON)
    assert.notEqual(reasonForCode(['python3', 'talk/x'], ['talk/x'], patterns), CODE_REASON)
    assert.equal(reasonForCode(['python3', '-c', 'print("config.json")'], [], patterns), CODE_REASON)
  })
})
