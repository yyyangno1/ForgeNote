const { randomUUID } = require('node:crypto')
const { LocalDataError } = require('./local-store')
function createDocumentSession(coordinator) {
  let id = randomUUID()
  const fail = () => { const error = new LocalDataError('页面或数据会话已变化，请重新打开；旧操作没有继续执行。'); error.code = 'STALE_SESSION'; throw error }
  function assertDocument(stamp) { if (!stamp || stamp.documentId !== id) fail() }
  return {
    snapshot: () => ({ ...coordinator.session(), documentId: id }),
    assertDocument,
    assert: (stamp, allowRecovery = false) => { assertDocument(stamp); coordinator.assertSession(stamp, allowRecovery) },
    rotate: () => { const old = id; id = randomUUID(); return old }
  }
}
module.exports = { createDocumentSession }
