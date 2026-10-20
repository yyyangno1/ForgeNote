const test = require('node:test')
const assert = require('node:assert/strict')
const { serviceSamplesComplete } = require('./m1-report-contract.cjs')
function report() {
  return { completed: true, quick: false, cases: [{ correct: true, operations: Object.fromEntries(Object.entries({ homeServiceBatch: 20, diaryListService: 100, diaryCalendarService: 100, learningStateService: 10, diarySaveDurableService: 100, consistentBackupService: 1 }).map(([name, count]) => [name, { count, samplesMs: Array(count).fill(1) }])) }] }
}
test('only completed full operation samples qualify, never mode alone', () => {
  assert.equal(serviceSamplesComplete(report()), true)
  for (const change of [r => { r.completed = false }, r => { delete r.completed }, r => { r.quick = true }, r => { r.cases = [] }, r => { r.cases[0].correct = false }]) {
    const value = report(); change(value); assert.equal(serviceSamplesComplete(value), false)
  }
})
test('missing / shortened / forged / nonfinite samples cannot pass', () => {
  for (const change of [r => { delete r.cases[0].operations.diarySaveDurableService }, r => { r.cases[0].operations.diarySaveDurableService.samplesMs.pop() }, r => { r.cases[0].operations.diarySaveDurableService.count = 99 }, r => { r.cases[0].operations.diarySaveDurableService.samplesMs[0] = NaN }, r => { r.cases[0].operations.diarySaveDurableService.samplesMs[0] = -1 }]) {
    const value = report(); change(value); assert.equal(serviceSamplesComplete(value), false)
  }
})
