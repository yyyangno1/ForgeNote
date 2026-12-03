// Application-owned navigation entry boundary: before leave guards can reject.
const listeners = new Set(), bound = new WeakSet()
export function registerActionNavigation(cancel) {
  listeners.add(cancel)
  return () => listeners.delete(cancel)
}
function cancelActions() { for (const cancel of [...listeners]) cancel() }
export function bindActionNavigation(router) {
  if (bound.has(router)) return router
  for (const name of ['push', 'replace']) {
    const original = router[name]
    router[name] = function (...args) { cancelActions(); return original.apply(this, args) }
  }
  bound.add(router)
  return router
}
