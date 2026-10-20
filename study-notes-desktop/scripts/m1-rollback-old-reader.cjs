// Fixed Node-only old-data-layer reader. Never imports Electron main/preload/UI.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict'), { createHash } = require('node:crypto')
const sha = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
async function main() {
  assert.equal(process.env.ELECTRON_RUN_AS_NODE, '1'); assert.equal(process.versions.electron, '30.5.1'); assert.equal(process.env.NODE_ENV, 'test')
  assert.equal(process.argv.length, 6)
  const [base, code, profile, nickname] = process.argv.slice(2)
  for (const file of [base, code, profile]) { assert.ok(path.isAbsolute(file)); assert.equal(await fs.realpath(file), file) }
  for (const file of [code, profile]) { const relative = path.relative(base, file); assert.ok(relative && !relative.startsWith('..') && !path.isAbsolute(relative)) }
  let fetchCalls = 0; const noNetwork = async () => { fetchCalls++; throw Error('No network in rollback rehearsal') }; globalThis.fetch = noNetwork
  const { createLocalStore } = require(path.join(code, 'local-store.js')), { createLearningService } = require(path.join(code, 'learning.js'))
  const store = createLocalStore(path.join(profile, 'personal')), learning = createLearningService(path.join(profile, 'personal/learning'), { store, secureStorage: {}, fetchImpl: noNetwork })
  const before = await store.snapshot()
  if (nickname !== '-') await store.request({ method: 'PUT', url: '/local/settings', data: { nickname } })
  const notes = await store.snapshot(), state = await learning.snapshot()
  assert.equal(fetchCalls, 0)
  process.stdout.write(JSON.stringify({ protocol: 'old-data-layer/1', electron: process.versions.electron, node: process.versions.node, nodeOnly: true, pid: process.pid, fetchCalls, nickname: notes.settings.nickname, beforeNickname: before.settings.nickname, notesHash: sha(notes), learningHash: sha(state), diaries: notes.diaries.length, todos: notes.todos.length, tasks: state.tasks.length, completedIds: state.tasks.filter(t => t.completed).map(t => t.id), normalizedLearningVersion: state.version }))
}
main().catch(error => { process.stderr.write(error.stack); process.exitCode = 1 })
