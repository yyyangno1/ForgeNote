// Candidate boundary scoring, not real-model accuracy. Holdout requires explicit --holdout.
const fs = require('node:fs/promises')
const path = require('node:path')
const assert = require('node:assert/strict')
const L = require('../electron/learning')
const P = require('../electron/learning-policy')
const G = require('../electron/learning-guards')
const { corpus, VERSION } = require('./m1-quality-corpus.cjs')
const lock = require('./m1-corpus-lock.json')
const digest = P.digest
async function main() {
  assert.equal(corpus.length, 60); assert.equal(new Set(corpus.map(row => row.id)).size, 60)
  assert.equal(corpus.filter(row => row.split === 'holdout').length, 20)
  assert.equal(digest(corpus), lock.qualityFingerprint, '语料或标签发生漂移；不得自动更新冻结预期')
  for (const category of ['positive', 'negative', 'mixed']) assert.equal(corpus.filter(row => row.category === category).length, 20)
  const selected = process.argv.includes('--holdout') ? corpus : corpus.filter(row => row.split !== 'holdout')
  const results = []
  for (const row of selected) {
    const sources = row.sources.map(source => ({ ...source, kind: 'diary', title: '合成语料', revision: 'fixture-' + row.id, truncated: Boolean(row.expected.truncated) }))
    const input = { sources, from: '2026-10-09', to: '2026-10-15', completedTitles: [] }
    const value = { facts: [], observations: [], tasks: row.titles.map(title => ({ title, minutes: 30, deadline: null, priority: 2, sources: [{ kind: 'diary', id: sources[0].id, quote: sources[0].content }] })), directionQuestion: null }
    const output = L.validateExtraction(value, input, '继续探索')
    const verified = output.tasks.filter(task => task.actionVerified).map(task => task.title).sort()
    const candidates = output.tasks.filter(task => !task.actionVerified).map(task => task.title).sort()
    const actualMinutes = output.facts.filter(fact => fact.kind === 'actual_duration').map(fact => fact.minutes).sort((a, b) => a - b)
    const expected = row.expected, errors = []
    const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b)
    if (!equal(verified, [...expected.verified].sort())) errors.push('verified')
    if (!equal(candidates, [...expected.candidates].sort())) errors.push('candidates')
    if (expected.absent.some(title => output.tasks.some(task => task.title === title))) errors.push('closed_task_resurrected')
    if (!equal(actualMinutes, [...expected.actualMinutes].sort((a, b) => a - b))) errors.push('actual_minutes')
    for (const [title, deadline] of Object.entries(expected.deadlines || {})) if ((output.tasks.find(task => task.title === title)?.deadline ?? null) !== deadline) errors.push('deadline')
    if ('medianMinutes' in expected && P.stats(output.facts).minutes !== expected.medianMinutes) errors.push('median')
    results.push({ id: row.id, category: row.category, split: row.split, passed: !errors.length, errors, actual: { verified, candidates, actualMinutes } })
  }
  const artifacts = path.resolve(__dirname, '../ui-artifacts')
  await fs.mkdir(artifacts, { recursive: true })
  const file = path.join(artifacts, process.argv.includes('--holdout') ? 'm1-quality-holdout.json' : 'm1-quality-development.json')
  const sourceFingerprints = Object.fromEntries(await Promise.all(['electron/learning.js', 'electron/learning-policy.js', 'electron/learning-guards.js', 'scripts/m1-quality-baseline.cjs'].map(async file => [file, digest(await fs.readFile(path.resolve(__dirname, '..', file), 'utf8'))])))
  const report = { version: VERSION, ruleVersion: G.RULE_VERSION, sourceFingerprints, corpusFingerprint: digest(corpus), testedAt: new Date().toISOString(), scope: 'Local rules with synthetic candidate proposals only; not an AI model eval', totalCorpus: 60, holdoutCount: 20, holdoutExecuted: process.argv.includes('--holdout'), tested: selected.length, passed: results.filter(row => row.passed).length, realModelCalls: 0, results }
  await fs.writeFile(file, JSON.stringify(report, null, 2))
  console.log(JSON.stringify({ ...report, results: results.filter(row => !row.passed), reportPath: file }, null, 2))
  // This is a baseline collector; nonzero if quality is not yet ready, not an invitation to relabel fixtures.
  if (report.passed !== report.tested) process.exitCode = 2
}
main().catch(error => { console.error(error); process.exitCode = 1 })
