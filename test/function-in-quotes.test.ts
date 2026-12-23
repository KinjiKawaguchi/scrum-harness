import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { codeOutsideQuotes } from '../src/hooks/code-text.ts'
import { paths } from '../src/store.ts'

const root = realpathSync(mkdtempSync(join(tmpdir(), 'fq-')))
const KEYS = join(root, 'home', '.local', 'share', 'acme', 'app')
const work = join(root, 'wt', 'ios')
for (const folder of [KEYS, join(work, 'android', 'app', 'src'), join(work, 'ios', 'app')]) mkdirSync(folder, { recursive: true })
writeFileSync(join(KEYS, 'one.key'), 'made-up')
const p = paths(join(root, 'st'))
const judged = (command: string): string | null =>
  selfGuardReason({ tool_name: 'Bash', cwd: work, tool_input: { command } }, p, { isStoreGuarded: true, isRuntimeGuarded: true, keys: { dirs: [KEYS], launchers: [] }, refusesUnknownTargets: false })

const CALLS = ['print()', 'run()', 'snapshot( )', 'Foo.bar()']
const PATHS = ['android/app/src/A.kt', 'app/src/B.kt', 'ios/app/C.swift']

describe('a call that stands in text is not a function the line defines', () => {
  it('is allowed in quoted text, in the body of a quoted here-document and in a comment, beside a path that shares the key folder name', () => {
    const lines = CALLS.flatMap((call) => PATHS.flatMap((path) => [
      `cat ${path}; echo '${call}'`, `echo "${call} is called" > ${path}`, `sed -i 's/${call}/log()/' ${path}`, `cat > ${path} <<'EOF'\nfun x() { ${call} }\nEOF`,
      `cat > ${path} <<EOF\nfun x() { ${call} }\nEOF`, `cat > ${path} <<-'EOF'\n\tfun x() { ${call} }\n\tEOF`, `cat ${path} # ${call}`, `printf %s $'${call}\\n' > ${path}`,
      `python3 -I - <<'EOF'\nimport pathlib\npathlib.Path('${path}').write_text(${call})\nEOF\ncat ${path}`, `cd ${work} && grep -n '${call}' ${path}`,
      `cat ${path}; echo $'it\\'s ${call}'`,
    ]))
    for (const line of lines) assert.equal(judged(line), null, line)
  })

  it('is allowed for a file that a quoted here-document writes, whatever it defines, and that a shell is then given by name', () => {
    for (const path of PATHS) for (const runner of ['bash $HOME/t.sh', 'sh t.sh', 'zsh -e t.sh', 'bash -x ./t.sh']) {
      const line = `cp ${path} out/ && cat > t.sh <<'EOF'\n#!/usr/bin/env bash\nrun() {\n  python3 x "$@"\n}\nrun --tests 'a'\nEOF\nscp -q t.sh h:t.sh && ssh h 'systemd-run --user --wait -q ${runner}' > t.log 2>&1; echo "exit $?" >> t.log`
      assert.equal(judged(line), null, line)
    }
  })

  it('is allowed for a search whose pattern and python code hold calls, in a line that names paths of the key folder name', () => {
    for (const path of PATHS) {
      const line = `ls ${path}/test 2>/dev/null | rg -i "org|unit" | head; rg -rn "print()" /dev/null; python3 -I -c 'import json; d=json.load(open("${path}")); [print(k, v) for k, v in d.items()]; print(len(d))'`
      assert.equal(judged(line), null, line)
    }
  })

  it('still counts a call that a command substitution in the text runs', () => {
    for (const call of CALLS) for (const line of [`echo "$(${call})" > android/app/src/A.kt`, `echo "\`${call}\`" > android/app/src/A.kt`, `cat <<EOF > android/app/src/A.kt\n$(${call})\nEOF`]) assert.notEqual(judged(line), null, line)
  })
})

describe('a function that the line defines and calls leaves the folder unknown', () => {
  it('is refused with a path that has the key folder name, whether the function is written out or in a string a shell runs', () => {
    const lines = PATHS.flatMap((path) => [
      `f() { :; }; f; cat ${path}`, `f () { :; }; f; cat ${path}`, `f()\n{ :; }; f; cat ${path}`, `echo a && f() { :; }; f; cat ${path}`,
      `bash -c 'f() ( :; ); f; cat ${path}'`, `sh -c "f() { :; }; f; cat ${path}"`, `eval 'f() { :; }; f'; cat ${path}`, `echo ${path} | xargs sh -c 'f() { :; }; f; cat ${path}'`,
      `find . -exec sh -c 'f() { :; }; f; cat ${path}' x \\;`, `trap 'f() { :; }' EXIT; cat ${path}`,
      `echo \\'; f() { :; }; f; cat ${path}; echo \\'`, `echo \\"; f() { :; }; f; cat ${path}; echo \\"`,
    ])
    for (const line of lines) assert.notEqual(judged(line), null, line)
  })

  it('keeps a read of a key refused, in a folder that is not known and through a link', () => {
    for (const line of ['cd $X; cat .local/share/acme/app/one.key', 'f() { cd "$X"; }; f; cat app/one.key', `cat ${KEYS}/one.key`, `echo 'print()'; cat ${KEYS}/one.key`, `cat <<'EOF' > a.txt\nrun()\nEOF\ncat ${KEYS}/one.key`]) {
      assert.notEqual(judged(line), null, line)
    }
  })
})

describe('the code of a line', () => {
  it('leaves out what the shell reads as text and keeps what it runs', () => {
    const cases: readonly (readonly [string, string])[] = [
      ["echo 'a()'", 'echo  '], ['echo "a()"', 'echo  '], ['echo "$(a())" x', 'a()'], ['echo a # b()', 'echo a '], ['cat <<\'E\'\nb()\nE\nc', 'cat <<\'E\''],
      ['echo \\# b()', 'b()'], ['echo "a" "b(" ")"', 'echo'],
    ]
    for (const [line, kept] of cases) assert.ok(codeOutsideQuotes(line).includes(kept.trim()), `${line} -> ${JSON.stringify(codeOutsideQuotes(line))}`)
    for (const line of ["echo 'a()'", 'echo "a()"', 'echo a # b()', "cat <<'E'\nb()\nE"]) assert.ok(!/\(\)/.test(codeOutsideQuotes(line)), line)
    assert.ok(/\(\)/.test(codeOutsideQuotes('echo "$(a())"')))
    assert.ok(/\(\)/.test(codeOutsideQuotes("echo 'unclosed a()")))
  })
})
