// In a hash router, popstate guards can open before the same navigation's
// hashchange event. Element Plus' default auto-close then hides the prompt
// without settling its promise. Only an explicit user action may settle it.
export function confirmUnsaved(showConfirm, message, title, options) {
  return showConfirm(message, title, { ...options, closeOnHashChange: false })
}
