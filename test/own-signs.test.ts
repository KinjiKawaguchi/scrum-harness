import assert from 'node:assert/strict'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { selfGuardReason } from '../src/hooks/self-guard.ts'
import { paths } from '../src/store.ts'

/** The folder below is only a name: nothing is made or read in it. */
const STORE = join(homedir(), 'made-up-folder', 'scrum')
const judged = (command: string): string | null => selfGuardReason({ tool_name: 'Bash', cwd: '/work/app', tool_input: { command } }, paths(STORE), { isStoreGuarded: true, isRuntimeGuarded: true, keys: null, refusesUnknownTargets: true })
const areLeftAlone = (lines: readonly string[]): void => {
  for (const line of lines) assert.equal(judged(line), null, line)
}
const areRefused = (lines: readonly string[]): void => {
  for (const line of lines) assert.notEqual(judged(line), null, line)
}

describe('a dollar sign in the code of a program', () => {
  it('makes no place unknown where the shell puts nothing in', () => {
    areLeftAlone([
      `python3 -c 'import re; print(re.search(r"a$", "b"))'`, `python3 -c 'import re; s = open("a.md").read(); open("a.md", "w").write(re.sub(r"x$", "y", s))'`, `node -e 'console.log(/a$/.test("b"))'`, `node -e 'fs.writeFileSync("a.md", s.replace(/a$/, "b"))'`,
      `perl -ne 'print if /a$/' f`, `perl -ne 'print "$1 $2" if /(a) (b)$/' f`, `perl -pi -e 's/(a)b/$1/' f.md`, `perl -0pi -e 's/(a)\\n(b)$/$1 > $2/g; s|c$||' f.md`, `ruby -ne 'puts $1 if /(a)$/' f`,
      `sed -i 's/a$//' f.md`, `sed -i '$d' f.md`, `sed -i -e '/a$/d' -e '$s/a/b/' f.md`, `perl -ne 's/a$//; print "$_"' f`, `perl -ne 'print $1 if m/^(a)$/ and !/b$/i' f`, `sed -i '' 's/$x/y/' f.md`,
    ])
  })
  it('is no pardon for a word the shell puts a value in, there or in another word', () => {
    areRefused([
      `sed -i 's/a$//' $x`, `sed -i 's/a$//' "$x"`, `sed -i "s/a$/$x/" f`, `sed -i '$d' $(cat f)`, 'sed -i \'$d\' `cat f`', `perl -pi -e 's/a$/b/' $x`, `python3 -c "open('$x', 'w')"`, `env -S "sed -i 1d $x"`, `env -S 'sed -i 1d \${x}'`,
      `sh -c 'sed -i s/a/b/ $1' x f`, `bash -c 'echo a > $x'`, `eval sed -i 1d '$x'`,
    ])
  })
  it('is no pardon for a place that the code decides', () => {
    areRefused([
      `perl -e 'open F, ">$f"'`, `perl -ne 'open F, ">$1" if /(.*)$/' f`, `perl -ne 'unlink $1 if /(.*)$/' f`, `perl -ne 'rmdir $1 if /(.*)$/' f`, `perl -ne '@ARGV = $1 if /(.*)/; $^I = ""; s/a$/b/; print' f`, `perl -i -ne '@ARGV = $1 if /(.*)/; s/a$/b/; print' f`, `perl -e '$^I = ""; while (<>) { s/a$/b/; print }' f`, `perl -pi -e 's/a(?{unlink $1})$/b/' f`, `perl -ne 'print 1/unlink($1)/ 2 if /(.*)$/' f`, `perl -ne 'qx(tee $1) if /(.*)$/' f`, `ruby -ne '%x(tee #$1) if /(.*)$/' f`, `cp a 'b$'`, `perl -pi -e 's/(.*)/unlink $1/e' f`, `perl -ne 's/(.*)$/unlink $1/e; # e=1' f`, `perl -pi -e 's/a$/@{[unlink $1]}/' f`, 
      `perl -ne 'qx(rm $1) if /(.*)/' f`, `ruby -ne 'File.write($1, "") if /(.*)$/' f`, `php -r 'file_put_contents($x, "a");'`, `python3 -c 'import os; os.system("rm $1")'`, 'node -e \'fs.writeFileSync(`${d}/a`, "")\'',
    ])
  })
  it('is no pardon where a `/` that starts no pattern, or a pattern that has code in it, hides what the code does', () => {
    areRefused([
      `perl -lne 'print "(/"; open F, ">$_"; print "/"' f`, `perl -lne 'print ";s/"; unlink $_; "/ /"' f`, `perl -lne '# if /\nunlink $_\n# /' f`, `perl -lne 'print q(/); qx(tee $_); print q(/)' f`, `perl -lne 'tr/a/,/ && unlink($_) && tr/b//' f`, `perl -lne '$x{print}/2; unlink $_; 3/2' f`,
      `perl -lne '/$_[unlink $_]/' f`, `perl -lne 's/a|/$_[unlink $_]/' f`, `perl -lne 'print "$_[unlink $_]"' f`, `perl -lne 's/a$|/@{[unlink $_]}/' f`, `perl -lne 'print "@{[unlink $_]}"' f`, `perl -lne 'print if /@_[unlink $1]a$/' f`, `perl -lne 'print if /@{[unlink]}a$/' f`, `perl -lne 'print if /$_[unlink]a$/' f`, `perl -lne 'print if /(*{unlink $_})a$/' f`, `perl -lne 'print if /(*{unlink})a$/' f`, `perl -lne 's/(?{unlink})a$/b/' f`, `perl -lne 's/a(??{unlink})$/b/' f`, `perl -lne 's/a$/b/; unlink $_' f`, `perl -lne 'unlink $_; s/a$/b/' f`,
      `ruby -ne 'print "(/"; File.delete $_.chomp; print "/"' f`, `ruby -ne 'print if /#{File.delete($_.chomp)}/' f`, `ruby -ne 'print if /#{File.delete("a")}a$/' f`,
      `ruby -ne 's!a!File.delete $_.chomp!' f`, `ruby -ne 's,a$,File.delete("a"),' f`, `ruby -ne 'print if m/a$/' f`,
    ])
  })
  it('is no pardon for a guarded file that the line names', () => {
    areRefused([`sed -i '$d' ${STORE}/config.json`, `perl -pi -e 's/a$/b/' ${STORE}/config.json`, `node -e 'fs.writeFileSync("${STORE}/config.json", "a$")'`, `python3 -c 'import re; open("${STORE}/config.json", "w").write(re.sub("a$", "", "b"))'`])
  })
})
