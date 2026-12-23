'use strict'
// Live desktop regression only. Archived reports and focused suites retain their own totals.
const assert = require('node:assert/strict')

// Reviewed numbers of registered cases. Never derive the expected count from the run being checked.
const cases = Object.freeze({
  'guarded.test.cjs': 36,
  'learning.test.cjs': 20,
  'local-store.test.cjs': 7,
  'm1-action-confirm.test.cjs': 25,
  'm1-actor.test.cjs': 36,
  'm1-atomic-file.test.cjs': 35,
  'm1-build-gate.test.cjs': 6,
  'm1-build-npm.test.cjs': 7,
  'm1-candidate-build.test.cjs': 2,
  'm1-candidate-input.test.cjs': 5,
  'm1-capture-marker.test.cjs': 4,
  'm1-csp.test.cjs': 3,
  'm1-data-coordinator.test.cjs': 28,
  'm1-entry-coordinator.test.cjs': 43,
  'm1-execution-ui.test.cjs': 12,
  'm1-feedback-contract.test.cjs': 52,
  'm1-feedback-storage.test.cjs': 33,
  'm1-file-identity.test.cjs': 17,
  'm1-fixtures.test.cjs': 6,
  'm1-generation-store.test.cjs': 32,
  'm1-navigation.test.cjs': 25,
  'm1-package-provenance.test.cjs': 4,
  'm1-profile-copy.test.cjs': 6,
  'm1-raw-preservation.test.cjs': 21,
  'm1-recovery-commit.test.cjs': 23,
  'm1-report-contract.test.cjs': 2,
  'm1-restore-candidate.test.cjs': 32,
  'm1-restore-flow.test.cjs': 15,
  'm1-restore-history.test.cjs': 13,
  'm1-restore-input.test.cjs': 53,
  'm1-restore-process.test.cjs': 27,
  'm1-run-budget.test.cjs': 53,
  'm1-runtime-preload.test.cjs': 4,
  'm1-runtime-provenance.test.cjs': 4,
  'm1-todo-client.test.cjs': 5,
  'm1-todo-mutations.test.cjs': 24,
  'm1-toolchain-archive.test.cjs': 4,
  'm1-toolchain-download.test.cjs': 5,
  'm1-toolchain-identity.test.cjs': 2,
  'm1-toolchain-prepare.test.cjs': 6,
  'm1-toolchain.test.cjs': 3,
  'm1-upgrade-copy-faults.test.cjs': 20,
  'm1-upgrade-copy.test.cjs': 29,
  'm1-window-mode.test.cjs': 8,
  'm1-write-lease.test.cjs': 8,
  'reliability.test.cjs': 50,
  'test-artifact-policy.test.cjs': 35
})
const files = Object.keys(cases).map(name => 'scripts/' + name).sort()
const expected = Object.values(cases).reduce((sum, count) => sum + count, 0)

function regressionArgs(sourceHashes, tapPath) {
  const actual = Object.keys(sourceHashes).filter(name => /^scripts\/[^/]+\.test\.cjs$/i.test(name)).sort()
  assert.deepEqual(actual, files, 'Full regression file list changed. Review m1-regression.cjs before running.')
  return ['--test', '--test-timeout=60000', '--test-reporter=tap', '--test-reporter-destination=' + tapPath, ...files]
}

function totals(tap) {
  const result = {}
  for (const name of ['tests', 'pass', 'fail', 'cancelled', 'skipped', 'todo']) {
    const matches = [...tap.matchAll(new RegExp('^# ' + name + ' (\\d+)\\r?$', 'gm'))]
    assert.equal(matches.length, 1, 'Missing/ambiguous TAP total: ' + name)
    result[name] = Number(matches[0][1])
  }
  return result
}

function verifyRegression(tap) {
  const result = totals(tap)
  assert.deepEqual(result, { tests: expected, pass: expected, fail: 0, cancelled: 0, skipped: 0, todo: 0 })

  // These tests are flat. Require the Node reporter's plan and individual outcomes as well as its summary.
  let passed = 0, plan = false
  for (const line of tap.split(/\r?\n/)) {
    if (/^\d+\.\./.test(line)) {
      assert.equal(plan, false, 'Duplicate TAP plan')
      assert.equal(line, '1..' + expected)
      assert.equal(passed, expected, 'Incomplete TAP results')
      plan = true
    } else if (/^(?:ok\b|not ok\b|Bail out!)/.test(line)) {
      assert.ok(!plan && line.startsWith('ok ' + (passed + 1) + ' - '), 'Unexpected TAP result: ' + line)
      assert.doesNotMatch(line, /\s#\s*(?:SKIP|TODO)\b/i)
      passed++
    }
  }
  assert.ok(plan, 'Missing TAP plan')
  return result
}

module.exports = { regressionArgs, verifyRegression, totals }
