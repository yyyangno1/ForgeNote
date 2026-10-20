// Restore operations have a separate reply path: confirming intentionally
// revokes the old ordinary data lease. Never refresh that lease in the renderer.
export const restoreApi = Object.fromEntries(['choose', 'confirm', 'cancel', 'status', 'reload'].map(operation => [operation, async value => {
  const bridge = window.electronAPI?.restore
  if (!bridge) throw new Error('请使用支持备份恢复的本地桌面程序。')
  const result = await bridge[operation](value)
  if (!result.ok) { const error = new Error(result.error || '恢复操作未完成。'); error.code = result.code; throw error }
  return result.data
}]))
