import test from 'node:test'
import assert from 'node:assert/strict'
import { errorFrom, syntaxError, tidy } from './suite-agent.js'

test('an error said at the console keeps its line', () => {
  const e = errorFrom(['[hydra] Error running the sketch (line 3):', new ReferenceError('oscc is not defined')], 5)
  assert.equal(e.line, 3)
  assert.match(e.text, /ReferenceError: oscc is not defined/)
  assert.equal(errorFrom(['Hydra eval error:', new Error('x')]).line, undefined)
})

test('a text that does not parse says where, in the sketch\'s own lines', () => {
  assert.equal(syntaxError('osc(10).out()'), null)
  assert.equal(syntaxError('await 1\nyield\nosc().out()'), null)       // legal in a sketch
  const bad = syntaxError('osc(10)\n  .rotate(\n.out(')
  assert.equal(bad.line, 3)
  assert.equal(syntaxError('osc(20\n  .out(').line, 2)
  assert.match(bad.text, /^SyntaxError: /)
})

test('one error said twice is told once, with the line', () => {
  const err = new ReferenceError('oscc is not defined')
  const told = tidy([errorFrom(['[hydra] Error running the sketch (line 2):', err]), errorFrom(['Hydra eval error:', err]), errorFrom(['[hydra-vertex] Error:', 'bad shader'])])
  assert.equal(told.length, 2)
  assert.equal(told[0].line, 2)
  assert.match(told[1].text, /bad shader/)
})
