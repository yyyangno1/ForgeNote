// A confirmation grants one short-lived permit for its original context, not a boolean.
export function createActionConfirm({ show, renderMessage }) {
  let active = null, disposed = false
  function current(record) {
    if (disposed || active !== record || !record.valid || record.consumed) return false
    try { return record.isCurrent() === true } catch { return false }
  }
  function closeOwned(record) {
    if (!record.close || record.nativeSettled || record.closed || record.closeQueued) return
    record.closeQueued = true
    queueMicrotask(() => {
      record.closeQueued = false
      if (record.nativeSettled || record.closed) return
      record.closed = true
      try { record.close() } catch { /* The outer request is already cancelled. */ }
    })
  }
  function settle(record, value) {
    if (record.settled) return
    record.settled = true
    record.resolve(value)
    record.resolve = null
  }
  function invalidate(record) {
    if (!record) return
    record.valid = false
    if (active === record) active = null
    settle(record, null)
    closeOwned(record)
  }
  function cancel() { invalidate(active) }
  function request(message, title, options = {}, isCurrent = () => true) {
    cancel()
    if (disposed) return Promise.resolve(null)
    let resolve
    const result = new Promise(done => { resolve = done })
    const record = { resolve, valid: true, consumed: false, settled: false, nativeSettled: false, closed: false, closeQueued: false, close: null, isCurrent }
    active = record
    if (!current(record)) { invalidate(record); return result }
    // Do not accept callbacks/beforeClose/message overrides that bypass settlement.
    const config = { closeOnHashChange: false, distinguishCancelAndClose: true }
    for (const key of ['confirmButtonText', 'cancelButtonText', 'type']) if (typeof options[key] === 'string') config[key] = options[key]
    try {
      const native = show(handlers => {
        record.close = handlers.close
        if (!record.valid) closeOwned(record)
        return renderMessage(message)
      }, title, config)
      Promise.resolve(native).then(action => {
        record.nativeSettled = true
        if (action !== 'confirm' || !current(record)) { invalidate(record); return }
        settle(record, Object.freeze({ consume() {
          if (!current(record)) { invalidate(record); return false }
          record.consumed = true; record.valid = false; active = null
          return true
        } }))
      }, () => { record.nativeSettled = true; invalidate(record) })
    } catch { invalidate(record) }
    return result
  }
  return Object.freeze({ request, cancel, dispose() { disposed = true; cancel() } })
}
