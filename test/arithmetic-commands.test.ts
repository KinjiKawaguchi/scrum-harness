import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { isUnreadable } from '../src/hooks/command-reach.ts'

/** The ways to write arithmetic, with the expression `X`. */
const WAYS = ['((X))', 'echo $((X))', 'echo "$((X))"', 'echo $[X]', 'for ((X;;)) ls', 'for ((i=0;i<X;)); do ls; done', 'repeat 2 ((X))', 'if [[ -n a ]] ((X))', 'coproc ((X))', 'coproc N ((X))', 'time -p ((X))', 'function f ((X))', 'ls; ((X)) && ls']
const written = (way: string, expression: string): string => way.replace('X', () => expression)

describe('arithmetic that holds the text of a command', () => {
  it('is not read where the shell takes the quotes off and runs the command', () => {
    const hidden = [
      "'$(ls)'", "a['$(ls)']=1", 'a[\\$(ls)]=1', 'a["\\$(ls)"]=1', 'a[\\$\\(ls\\)]=1', "a['$\\(ls)']=1", "a['$'(ls)]=1", 'a["$"(ls)]=1', "a['`ls`']=1", 'a[\\`ls\\`]=1', "a[$'\\x24(ls)']=1", "a[$'\\x60ls\\x60']=1", 'a[$q(ls)]=1', 'a[${q}(ls)]=1',
      'a[<(ls)]=1', 'a[>(ls)]=1', 'a[b[1]+<(ls)]=1', "$(ls) + '$(ls)'", "`ls` + '$(ls)'", "$((1)) + '$(ls)'", "$(('$(ls)'))", "$(echo '(') + a['$(ls)'] + $(echo ')')", `"'" + '$(ls)'`, `a["'"] + a['$(ls)']`, `$"'" + '$(ls)'`,
    ]
    for (const way of WAYS) for (const expression of hidden) assert.equal(isUnreadable(written(way, expression)), true, written(way, expression))
  })
  it('is read where a quote or a backslash stands in a substitution, or hides no command', () => {
    const plain = [
      'i+1', "$(awk '{print $(NF-1)}' f) + 1", "$(sed -n 's/\\(a\\)/\\1/p' f) + 1", '$(echo \\( | wc -c)', '`echo \\`date\\``', '"$(wc -l < f)" + 1', "a['x y']", "a['x\\y']", 'a[\\$k]', 'a["$k"]', 'a[1]<(2)', '(1+2)*(3)', '$x*(2)', '${x}+(2)', '$(date +%s)-$(stat -c %Y f)', '$((1+2))*3', `a["it's $(ls)"]`, `a['"'] + $(ls)`,
    ]
    for (const way of WAYS) for (const expression of plain) assert.equal(isUnreadable(written(way, expression)), false, written(way, expression))
  })
})
