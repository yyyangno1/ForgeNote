import { ElMessage } from 'element-plus'

async function invoke(operation, value, { silent = false } = {}) {
  try {
    const bridge = window.electronAPI?.local
    if (!bridge) throw new Error('请从学习记事本桌面程序打开本地版。')
    const result = await bridge[operation](value)
    if (!result.ok) { const error = new Error(result.error || '本机数据保存失败，请重试。'); error.code = result.code; throw error }
    return result.data
  } catch (error) {
    if (!silent) ElMessage.error({ message: error.message || '本机数据读写失败，请重试。', grouping: true })
    throw error
  }
}
export const localRequest = {
  get: (url, config) => invoke('request', { method: 'GET', url, params: config?.params }),
  post: (url, data, config) => invoke('request', { method: 'POST', url, data, params: config?.params }),
  put: (url, data, config) => invoke('request', { method: 'PUT', url, data, params: config?.params }),
  delete: (url, config) => invoke('request', { method: 'DELETE', url, data: config?.data, params: config?.params })
}
export const personalApi = {
  getSettings: options => invoke('request', { method: 'GET', url: '/local/settings' }, options),
  saveSettings: nickname => localRequest.put('/local/settings', { nickname }),
  info: options => invoke('info', undefined, options),
  backup: () => invoke('backup'),
  openFolder: () => invoke('openFolder')
}
