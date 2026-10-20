// Capture overlapping stable snapshots. Writing a manifest last makes partial backups identifiable.
const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { digest } = require('./learning-policy')
const { LocalDataError } = require('./local-store')
async function backupPersonal(store, learning, now = () => new Date()) {
  const assertWritable = async () => { await store.assertWritable?.(); await learning.assertWritable?.() }
  await assertWritable()
  let notes, state
  for (let attempt = 0; attempt < 3; attempt++) {
    const firstNotes = await store.snapshot(), firstLearning = await learning.snapshot()
    const lastNotes = await store.snapshot(), lastLearning = await learning.snapshot()
    if (digest(firstNotes) === digest(lastNotes) && digest(firstLearning) === digest(lastLearning)) { notes = firstNotes; state = firstLearning; break }
  }
  if (!notes) throw new LocalDataError('记录正在频繁更新，暂未生成完整备份，请稍后重试。')
  const folder = path.join(store.directory, 'backups')
  await assertWritable()
  await fs.mkdir(folder, { recursive: true })
  const id = now().toISOString().replace(/[:.]/g, '-') + '-' + randomUUID().slice(0, 8)
  const filePath = path.join(folder, 'notes-' + id + '.json'), learningPath = path.join(folder, 'learning-' + id + '.json'), manifestPath = path.join(folder, 'backup-' + id + '.json')
  await assertWritable(); await fs.writeFile(filePath, JSON.stringify(notes, null, 2), { flag: 'wx' })
  await assertWritable(); await fs.writeFile(learningPath, JSON.stringify(state, null, 2), { flag: 'wx' })
  await assertWritable(); await fs.writeFile(manifestPath, JSON.stringify({ version: 1, complete: true, id, files: [{ name: path.basename(filePath), sha256: digest(notes) }, { name: path.basename(learningPath), sha256: digest(state) }] }, null, 2), { flag: 'wx' })
  return { filePath, learningPath, manifestPath }
}
module.exports = { backupPersonal }
