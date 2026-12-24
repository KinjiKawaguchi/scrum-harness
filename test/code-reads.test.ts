import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { isMerelyRead } from '../src/hooks/code-reads.ts'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths, type Paths } from '../src/store.ts'

const bash = (command: string) => ({ tool_name: 'Bash', tool_input: { command } })

/** Code that does more than read: every one is refused. */
const CHANGES = [
  "from pathlib import Path\nPath('/h/config.json').open('w')", "open('/h/config.json', 'w')", "open(p, mode='a')", "list(map(open, ['/h/config.json']))", "o = open\no('/h/config.json','w')",
  "require('fs').writeFileSync('/h/config.json','x')", "file_put_contents('/h/config.json','x');", "File.write '/h/config.json', 'x'", "File.open('/h/config.json', 'w:UTF-8')",
  'open(F, ">", "/h/config.json")', 'unlink "/h/config.json"', "fs['writeFileSync']('/h/config.json','x')", "getattr(os, 'replace')('a','b')", "os.replace('a','/h/config.json')", 'fh = open(p, m)',
  "with open('/h/config.json', 'w') as f: pass", "exec('x')", "__import__('os').remove('/h/config.json')", 'import subprocess', 'from os import replace', "shutil.move('a','/h/config.json')",
  "pathlib.Path('/h/config.json').write_text('x')", 'p.touch()', "x = f.write\nx('a')", "fn(open('/h/config.json'))(1)", "open('/h/config.json','r+')", "require('fs').appendFileSync('/h/config.json','x')",
  "require(m).run('/h/config.json')", "Deno.writeTextFileSync('/h/config.json','x')", "Bun.write('/h/config.json','x')", "File.delete '/h/config.json'", "FileUtils.rm '/h/config.json'",
  "os.chmod('/h/config.json', 0o777)", "import os\nos.truncate('/h/config.json', 0)", "open('/h/config.json')\nopen('/h/config.json', mode = 'w')", "require('child_process').foo('/h/config.json')", 'x = `cp a /h/config.json`',
  "x=4 //2;os.replace('a','/h/config.json')", 'puts "#{File.rename(\'a\',\'/h/config.json\')}"', 'print "@{[unlink \'/h/config.json\']}"', "$g='rename';$g('a','/h/config.json');",
  "cpSync=1;fs.cpSync('a','/h/config.json')", "$g='file_put_contents';$g('/h/config.json','x');", "File.new('/h/config.json','w')", 'IO.readlines("|id")', 'open("|id")', "print(f'{p.touch()}')",
  "const c = require('child_process')\nconsole.log(require('/h/config.json'))", "const fs = require('fs'); const w = fs['write' + 'FileSync']; w('/h/config.json', 'x')", "const o = require('fs').createWriteStream; o('/h/config.json')", "import os\nos.open('/h/config.json', os.O_WRONLY)",
]

/** Code that only reads: every one passes. */
const READS = [
  "import json\nprint(json.dumps(json.load(open('/h/config.json'))))", "print(open('/h/config.json','r').read())\nd = {'a': 1}\nprint(d['a'])", "import json\nd=json.load(open('/h/config.json'))\nprint(d['links'], d.get('workingSettings'))",
  "console.log(JSON.parse(require('fs').readFileSync('/h/config.json','utf8')).workingSettings.staffing)", "const fs=require('fs');console.log(JSON.parse(fs.readFileSync(process.env.D+'/config.json','utf8')).map(k=>k))",
  "puts File.read('/h/config.json')", "puts JSON.parse(File.read('/h/config.json'))['a']", "echo file_get_contents('/h/config.json');", 'open(F,"<","/h/config.json"); while(<F>){print}',
  "import os\nprint(open(os.environ['D']+'/talk/applied-settings.json').read())", "print(list(map(lambda k: k, open('applied-settings.json'))))", "print(open('/h/config.json', encoding='utf8').read())",
  "d = {'a': 1}\nprint(f\"{d['a']}\", rb'x', 'copyright moved')", "const d = {a: 1}\nfor (const [k, v] of Object.entries(d)) console.log(k, v)\nconst {a} = d\nconsole.log(a)", '# a note\nprint(1)',
  'open(F,"<","/h/config.json"); print $_ while <F>', 'open(F,"<","/h/config.json"); my @all = <F>; print @all',
  "console.log(require('/h/config.json'))", "import json\nwith open('/h/config.json') as f:\n    data = json.load(f)\nprint(data['a'])", "import json\nprint(json.load(open('/h/config.json'))['links'])", 'print(1)',
]

describe('code that does nothing but read', () => {
  it('is told from code that changes a file, starts a program, or calls by an alias or a computed name', () => {
    for (const code of CHANGES) assert.equal(isMerelyRead(code), false, code)
    for (const code of READS) assert.equal(isMerelyRead(code), true, code)
  })

  it('is not told so where a name is neither known nor made in the code', () => {
    assert.equal(isMerelyRead('print(a)'), false)
    assert.equal(isMerelyRead('a = 1\nprint(a)'), true)
  })

  it('is not told so where its language cannot tell it apart from its texts, or finds code in a text', () => {
    assert.equal(isMerelyRead('puts <<E\nprint\nE', ['ruby']), false)
    assert.equal(isMerelyRead('print "$ENV[1]"', ['perl']), true)
    assert.equal(isMerelyRead('print "$ENV[touch(1)]"', ['perl']), false)
  })

  it('reads the whole of a command line for what it changes, where the code may stand in a quoted word', () => {
    assert.equal(isMerelyRead(`echo "require('fs').writeFileSync('/h/config.json','x')" | node`), false)
    assert.equal(isMerelyRead(`echo "print(open('/h/config.json').read())" | python3 -`), true)
  })

  it('is judged in a time a hook has for code with a name after name and a quote that never closes', () => {
    const started = Date.now()
    for (const code of ['open('.repeat(5000) + "'q'", 'a.b('.repeat(5000), "'".repeat(20000), 'x = x + 1\n'.repeat(3000), '(' .repeat(10000)]) isMerelyRead(code)
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`)
  })
})

describe('code that names a file of the guard, by the program that runs it', () => {
  let p: Paths
  beforeEach(() => {
    p = paths(mkdtempSync(join(tmpdir(), 'scrum-code-reads-')))
  })
  const change = "open('/h/talk/applied-settings.json', 'w')"
  const read = "print(open('/h/talk/applied-settings.json').read())"
  const reason = (command: string): string | null => selfGuardReason(bash(command), p)

  it('is refused when it changes the file and passes when it reads it, for each program that runs code, by the name of a version too', () => {
    for (const program of ['python', 'python3', 'python3.12', 'node', 'nodejs', 'ruby', 'perl', 'php', 'deno', 'bun', 'lua', 'Rscript']) {
      assert.notEqual(reason(`${program} -c "${change}"`), null, `${program} -c`)
      assert.notEqual(reason(`${program} -e "${change}"`), null, `${program} -e`)
      assert.equal(reason(`${program} -c "${read}"`), null, `${program} reads`)
    }
  })

  it('is judged when the code stands on the input, however the program is given its options and its arguments', () => {
    for (const head of ['python3 -', 'python3 - a b', 'python3 -W ignore -', 'python3 -u -', 'python3 /dev/stdin', 'python3', 'node -', 'node --input-type=module -', 'ruby -', 'python3.12 -', 'nodejs -', 'deno run -', 'bun -', 'perl -'])
      assert.notEqual(reason(`${head} <<'EOF'\n${change}\nEOF`), null, head)
    for (const head of ['python3 -', 'node -', 'ruby -'])
      assert.equal(reason(`${head} <<'EOF'\n${read}\nEOF`), null, head)
  })

  it('is refused when the code on the input writes the message store, and not only the files of the guard by name', () => {
    assert.notEqual(reason(`python3 - <<'EOF'\nopen('${join(p.dir, 'talk', 'inbox', 'x.json')}', 'w').write('x')\nEOF`), null)
    assert.notEqual(reason(`python3 - <<'EOF'\nimport os\nos.replace('/tmp/x', '${join(p.dir, 'talk', 'messages', 'm.json')}')\nEOF`), null)
    assert.notEqual(reason(`node - <<'EOF'\nrequire('fs').createWriteStream('${join(p.dir, 'cache', 'shell-patterns')}')\nEOF`), null)
  })

  it('is judged once for a line with many programs, and in a time a hook has', () => {
    const started = Date.now()
    reason(`${'node;'.repeat(2000)}python3 - <<'EOF'\n${'open('.repeat(4000)}'q' config.json\nEOF`)
    reason(`python3 ${'<<a '.repeat(3700)}\nconfig.json\na`)
    reason(`python3 -\n${'<<a\n'.repeat(20000)}config.json\na`)
    reason(`python3 -\n${Array.from({ length: 15000 }, (_, at) => `<<a${at}\n`).join('')}config.json`)
    assert.ok(Date.now() - started < 3000, `took ${Date.now() - started} ms`)
  })

  it('is not refused for a file it is given to read as an argument, and is refused when what runs with it does more than read', () => {
    for (const command of ['python3 check.py config.json', 'node build.js --config config.json', 'python3 -m json.tool config.json', 'ruby -rjson tool.rb config.json'])
      assert.equal(reason(command), null, command)
    for (const command of ['F=/h/config.json python3 -c "open(__import__(\'os\').environ[\'F\'], \'w\')"', 'python3 -c "import foo;foo.run()" config.json', "perl -e'unlink@ARGV' config.json"])
      assert.notEqual(reason(command), null, command)
  })

  it('judges the code of a here-document by its body, not by the rest of the line', () => {
    assert.equal(reason(`cd app\ngit diff -- config.json\npython3 - <<'EOF'\nprint(1)\nEOF`), null)
    assert.equal(reason(`git diff -- config.json && python3 - <<'EOF'\nimport json\nprint(json.load(open('config.json')))\nEOF`), null)
    assert.notEqual(reason(`python3 - config.json <<'EOF'\nopen(sys.argv[1], 'w')\nEOF`), null)
    assert.notEqual(reason(`git diff -- config.json && python3 - <<'EOF'\nopen('/h/config.json', 'w')\nEOF`), null)
  })

  // Every way a command line hands code to an interpreter is refused when the code does more than read a file of the guard, and passes when it reads.
  const CARRIERS: Readonly<Record<string, (code: string) => string>> = {
    'here-document': (code) => `python3 - <<'EOF'\n${code}\nEOF`,
    'here-document with an indented end word inside': (code) => `python3 - <<'EOF'\nx = 1\n  EOF\n${code}\nEOF`,
    'two here-documents on a line': (code) => `cat <<A; python3 - <<B\nB\nA\n${code}\nB`,
    'two here-documents, the second read after the first': (code) => `cat <<A; python3 - <<B\nx\nA\n${code}\nB`,
    'opener-like text in a comment before the real one': (code) => `echo a # <<E\npython3 - <<B\n"""\nE\n"""\n${code}\nB`,
    'opener-like text after a backslash before the real one': (code) => `echo a \\<\\<E\npython3 - <<B\n"""\nE\n"""\n${code}\nB`,
    'opener continued on the next line': (code) => `python3 - <<\\\nEOF\n${code}\nEOF`,
    'redirect sign continued on the next line': (code) => `python3 - <\\\n<EOF\n${code}\nEOF`,
    'delimiter with a blank in it, through cat': (code) => `cat <<'A B' | python3\n${code}\nA B`,
    'delimiter with a semicolon in it, through cat': (code) => `cat <<"A;B" | python3 -\n${code}\nA;B`,
    'delimiter with a newline in it, through cat': (code) => `cat <<'A\nB' | python3\n${code}\nA\nB`,
    'end word with a blank after it': (code) => `python3 - <<'EOF'\nx = 1\nEOF \n${code}\nEOF`,
    'here-document with a delimiter in two parts': (code) => `python3 - <<E"OF"\n${code}\nEOF`,
    'indented here-document': (code) => `python3 - <<-EOF\n\t${code}\n\tEOF`,
    'here-string': (code) => `python3 <<< "${code}"`,
    'variable and echo': (code) => `C="${code}"; echo "$C" | python3 -`,
    'variable and here-string': (code) => `C="${code}"; python3 <<< "$C"`,
    'exported variable and printf': (code) => `export C="${code}"; printf '%s' "$C" | python3`,
    'group': (code) => `{ echo "${code}"; } | python3 -`,
    'command echo': (code) => `command echo "${code}" | python3 -`,
    'env echo': (code) => `env echo "${code}" | python3 -`,
    'awk': (code) => `awk 'BEGIN{print "${code}"}' | python3`,
    'sed': (code) => `echo x | sed 's/x/${code}/' | python3`,
    'yes': (code) => `yes "${code}" | head -1 | python3`,
    'jq': (code) => `jq -nr '"${code}"' | python3`,
    'xargs': (code) => `echo "${code}" | xargs python3 -c`,
  }

  it('is refused for every way a command line hands code to an interpreter, and passes for a read', () => {
    for (const [carrier, hand] of Object.entries(CARRIERS)) {
      assert.notEqual(reason(hand("open('/h/config.json', 'w')")), null, carrier)
      if (carrier.startsWith('here-document') || carrier === 'indented here-document') assert.equal(reason(hand("print(open('/h/config.json').read())")), null, carrier)
    }
  })

  it('does not take the rest of a line for code', () => {
    for (const command of ['cd app && git diff -- config.json', 'git commit -m "update config.json handling"', 'echo "see config.json" | wc -c', "cat config.json\npython3 - <<'EOF'\nprint(1)\nEOF"])
      assert.equal(reason(command), null, command)
  })

  it('lets a script run by its file name, and the code that does not name a file of the guard', () => {
    for (const command of ['python3 script.py', 'node run.js', "python3 -c \"print(open('/tmp/notes.txt','w'))\"", "python3 - <<'EOF'\nprint(1)\nEOF", "python3 -m http.server"])
      assert.equal(reason(command), null, command)
  })
})
