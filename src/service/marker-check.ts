/** Run by the placing script with the program it is about to put in use: whether the marker of root names the folders the script was given. */
import { VIEW_MARKER } from '../view/marker.ts'
import { markerProblems } from './view-check.ts'

const [stateRoot = '', viewRoot = ''] = process.argv.slice(2)
const problems = markerProblems(VIEW_MARKER, { stateRoot, viewRoot })
for (const problem of problems) process.stderr.write(`${problem}\n`)
process.exitCode = problems.length === 0 ? 0 : 1
