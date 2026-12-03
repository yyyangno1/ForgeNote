<template>
  <div class="workspace">
    <aside class="sidebar">
      <RouterLink to="/home" class="brand" aria-label="学习记事本首页">
        <span class="brand-icon"><el-icon><Notebook /></el-icon></span>
        <div><strong>拾日</strong><span>学习记事本</span></div>
      </RouterLink>
      <span class="nav-label">我的空间</span>
      <nav class="navigation" aria-label="主导航">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" :class="['nav-item', { selected: isSelected(item.path) }]" :aria-current="isSelected(item.path) ? 'page' : undefined">
          <el-icon><component :is="item.icon" /></el-icon><span>{{ item.label }}</span>
          <span v-if="item.path === '/home'" class="nav-day">{{ day }}</span>
        </RouterLink>
      </nav>
      <div class="sidebar-bottom">
        <div class="sidebar-note"><span class="little-line"></span><p>记录一点，<br>积累一点。</p></div>
        <RouterLink to="/settings" :class="['nav-item', { selected: route.path === '/settings' }]" :aria-current="route.path === '/settings' ? 'page' : undefined"><el-icon><Setting /></el-icon>设置</RouterLink>
        <div class="profile"><span class="avatar">{{ initial }}</span><div class="profile-text"><strong>{{ displayName }}</strong><span>{{ isLocalMode ? '本地个人版' : '个人学习空间' }}</span></div><el-icon v-if="isLocalMode" class="local-indicator" title="记录保存在这台电脑"><Monitor /></el-icon><button v-else class="icon-button" title="退出登录" aria-label="退出登录" @click="logout"><el-icon><SwitchButton /></el-icon></button></div>
      </div>
    </aside>
    <main class="workspace-main">
      <header class="workspace-toolbar"><span class="breadcrumb">我的空间 <span>/</span> <strong>{{ sectionName }}</strong></span><span class="toolbar-date">{{ formattedDate }}</span></header>
      <div class="workspace-content"><RouterView /></div>
    </main>
  </div>
</template>
<script setup>
import { computed, ref, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useActionConfirm } from '@/composables/useActionConfirm'
import { useUserStore } from '@/store/user'
import dayjs from 'dayjs'
import { businessDate } from '@/utils/business-date'
import { isLocalMode } from '@/config/storage'
const route = useRoute()
const router = useRouter()
const user = useUserStore()
const logoutConfirmation = useActionConfirm(() => JSON.stringify([user.token, user.userId]))
let accountEpoch = 0, logoutPending = false
watch(() => [user.token, user.userId], () => { accountEpoch++ }, { flush: 'sync' })
const now = ref(businessDate())
let timer
const navItems = [
  { path: '/home', label: '今天', icon: 'Sunny' },
  { path: '/diary-list', label: '我的日记', icon: 'Document' },
  { path: '/calendar', label: '日历', icon: 'Calendar' },
  { path: '/todo', label: '待办事项', icon: 'CircleCheck' },
  ...(isLocalMode ? [{ path: '/learning-list', label: '学习清单', icon: 'Tickets' }] : [])
]
const displayName = computed(() => user.nickname || user.username || '我的账号')
const initial = computed(() => displayName.value.slice(0, 1).toUpperCase())
const day = computed(() => dayjs(now.value).format('DD'))
const formattedDate = computed(() => dayjs(now.value).format('YYYY年M月D日'))
const isSelected = path => route.path === path || (path === '/diary-list' && route.path.startsWith('/diary/'))
const sectionName = computed(() => navItems.find(item => isSelected(item.path))?.label || '设置')
async function logout() {
  if (isLocalMode || logoutPending) return
  const epoch = accountEpoch, token = user.token, userId = user.userId
  const sameAccount = () => accountEpoch === epoch && user.token === token && user.userId === userId
  logoutPending = true
  try {
    const permit = await logoutConfirmation.request('退出当前账号？尚未保存的日记会在离开时再次提醒。', '退出登录', { confirmButtonText: '退出', cancelButtonText: '取消' }, sameAccount)
    if (!permit?.consume()) return
    const result = await router.push({ path: '/login', query: { logout: '1' } })
    if (!result && sameAccount()) user.logout()
  } finally { logoutPending = false }
}
onMounted(() => {
  timer = setInterval(() => { now.value = businessDate() }, 30000)
  if (isLocalMode) user.loadLocalProfile().catch(() => {})
})
onUnmounted(() => clearInterval(timer))
</script>
<style scoped>
.workspace { height: 100%; display: flex; overflow: hidden; }
.sidebar { width: 216px; flex-shrink: 0; background: var(--sidebar); border-right: 1px solid var(--line); display: flex; flex-direction: column; padding: 34px 16px 16px; }
.brand { display: flex; align-items: center; gap: 12px; padding: 0 12px; margin-bottom: 47px; }
.brand-icon { width: 36px; height: 40px; display: grid; place-items: center; background: #e7dec9; color: #846b3b; border: 1px solid #d9cdb3; border-radius: 8px; box-shadow: inset 3px 0 #d3c19a; font-size: 22px; }
.brand strong { display: block; font-size: 19px; letter-spacing: 3px; font-weight: 600; }
.brand div > span { display: block; color: var(--muted); font-size: 10px; letter-spacing: 1px; margin-top: 3px; }
.nav-label { font-size: 11px; letter-spacing: .6px; color: #999a91; padding: 0 14px; margin-bottom: 12px; }
.navigation { display: flex; flex-direction: column; gap: 5px; }
.nav-item { display: flex; align-items: center; gap: 12px; height: 42px; border-radius: 7px; padding: 0 14px; color: #73756c; font-size: 13px; transition: background .15s; }
.nav-item > .el-icon { font-size: 18px; }
.nav-item:hover { background: #e9e7e0; }
.nav-item.selected { color: #8c682e; background: #e7e0d0; font-weight: 600; }
.nav-day { margin-left: auto; font-size: 11px; font-weight: 400; opacity: .75; }
.sidebar-bottom { margin-top: auto; }
.sidebar-note { padding: 32px 14px; }
.little-line { display: block; height: 1px; width: 20px; background: #ccc8ba; margin-bottom: 12px; }
.sidebar-note p { color: #a2a197; font-size: 12px; line-height: 1.9; letter-spacing: 1px; }
.profile { display: flex; align-items: center; gap: 10px; border-top: 1px solid #e0dfd7; margin-top: 15px; padding: 18px 4px 0; }
.avatar { flex-shrink: 0; display: grid; place-items: center; width: 31px; height: 31px; border-radius: 50%; background: #e0e2d8; color: #6f7c61; font-size: 13px; }
.profile-text { min-width: 0; flex: 1; }
.profile strong { display: block; font-size: 12px; font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.profile-text span { display: block; font-size: 10px; color: var(--muted); margin-top: 4px; }
.profile .icon-button { padding: 6px; }
.local-indicator { color: var(--green); font-size: 16px; margin-right: 8px; }
.workspace-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.workspace-toolbar { height: 57px; flex-shrink: 0; display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--line); padding: 0 36px; font-size: 11px; color: #96988e; }
.breadcrumb { display: flex; gap: 13px; align-items: center; }.breadcrumb strong { color: #686b61; font-weight: 400; }
.toolbar-date { font-variant-numeric: tabular-nums; }
.workspace-content { flex: 1; min-height: 0; }
@media (max-width: 1050px) { .sidebar { width: 190px; padding-inline: 12px; }.workspace-toolbar { padding: 0 28px; } }
@media (max-width: 720px) { .sidebar { width: 72px; padding: 24px 10px 12px; }.brand { padding: 0; justify-content: center; margin-bottom: 32px; }.brand div,.nav-label,.nav-item span:not(.el-icon),.sidebar-note,.profile-text,.avatar { display: none; }.nav-item { padding: 0; justify-content: center; font-size: 0; gap: 0; }.nav-item .el-icon { font-size: 21px; }.profile { justify-content: center; }.workspace-toolbar { padding: 0 18px; } }
</style>
