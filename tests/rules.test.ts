import { expect, test } from 'claude-code/testing'

import { MAX_RULES, changeRules, ruleRefs } from '../hooks/rules'

test('bad calls change nothing and say what is wrong', () => {
  for (const input of [{}, { action: 'add' }, { action: 'add', text: '  ' }, { action: 'remove' }, { action: 'remove', number: 3 }, { action: 'change', number: 0, text: 'x' }, { action: 'change', number: 1 }]) {
    expect('problem' in changeRules(['a', 'b'], input)).toBe(true)
  }
})

test('the same rule is not listed twice, but another limit is another rule', () => {
  const said = changeRules(['Use at most 30% GPU.'], { action: 'add', text: 'use at most 30%  gpu' })
  expect('rules' in said && said.rules).toEqual(['Use at most 30% GPU.'])
  const other = changeRules(['Use at most 30% GPU.'], { action: 'add', text: 'Use at most 50% GPU.' })
  expect('rules' in other && other.rules).toHaveLength(2)
})

test('a full list refuses instead of dropping a rule', () => {
  const full = Array.from({ length: MAX_RULES }, (_, i) => `rule ${i}`)
  expect('problem' in changeRules(full, { action: 'add', text: 'one more' })).toBe(true)
})

test('rule mentions are read in range and taken out of the text', () => {
  const { nums, rest } = ruleRefs('drop rule 2 and rule #9, then fix #1', 3)
  expect(nums).toEqual([2])
  expect(rest).not.toContain('#9')
  expect(rest).toContain('#1')
})
