import { ElMessage } from 'element-plus'

async function invoke(operation, value, { silent = false } = {}) {
  try {
    const bridge = window.electronAPI?.learning
    if (!bridge) throw new Error('请打开更新后的本地桌面版。')
    const result = await bridge[operation](value)
    if (!result.ok) throw new Error(result.error || '学习清单保存失败，请重试。')
    return result.data
  } catch (error) {
    if (!silent) ElMessage.error({ message: error.message || '操作未成功，请重试。', grouping: true })
    throw error
  }
}
export const learningApi = Object.fromEntries(['getState', 'savePreferences', 'saveConfig', 'testConnection', 'analyze', 'continueAnalysis', 'replan', 'cancel', 'saveSupplement', 'saveTask', 'toggleTask', 'recordFeedback', 'deleteTask', 'importTask', 'schedule'].map(operation => [operation, (value, options) => invoke(operation, value, options)]))
