import { h, onScopeDispose, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate } from 'vue-router'
import { ElMessageBox } from 'element-plus'
import { createActionConfirm } from '@/utils/action-confirm.mjs'
import { registerActionNavigation } from '@/utils/action-navigation.mjs'

export function useActionConfirm(context) {
  const controller = createActionConfirm({ show: (...args) => ElMessageBox.confirm(...args), renderMessage: text => h('span', text) })
  const cancel = () => controller.cancel()
  const unregister = registerActionNavigation(cancel)
  onBeforeRouteLeave(cancel)
  onBeforeRouteUpdate(cancel)
  window.addEventListener('hashchange', cancel)
  window.addEventListener('popstate', cancel)
  if (context) watch(context, cancel, { flush: 'sync' })
  onScopeDispose(() => {
    unregister(); controller.dispose()
    window.removeEventListener('hashchange', cancel)
    window.removeEventListener('popstate', cancel)
  })
  return controller
}
