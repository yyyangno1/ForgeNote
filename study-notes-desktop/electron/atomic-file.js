const fs = require('node:fs/promises')
const { setTimeout: delay } = require('node:timers/promises')

// Retry the replacement syscall, never the business action or writing the payload.
// The caller must have synced/closed a unique temporary file on the same volume.
// No delete-target fallback: permanent failure must leave the confirmed file intact.
const BACKOFF_MS = Object.freeze([20, 40, 80, 160])
const WINDOWS_BUSY = new Set(['EPERM', 'EACCES', 'EBUSY'])
async function replaceSyncedFile(from, to, { io = fs, platform = process.platform, wait = delay, beforeAttempt = () => {} } = {}) {
  for (let attempt = 0; ; attempt++) {
    await beforeAttempt()
    try { return await io.rename(from, to) }
    catch (error) {
      if (platform !== 'win32' || !WINDOWS_BUSY.has(error.code) || attempt >= BACKOFF_MS.length) throw error
      await wait(BACKOFF_MS[attempt])
    }
  }
}
module.exports = { replaceSyncedFile, BACKOFF_MS }
