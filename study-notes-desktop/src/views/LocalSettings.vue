<template>
  <div class="page-container"><div class="settings-inner">
    <header class="page-header"><div><span class="eyebrow">让这里更像你</span><h1 class="page-title">设置</h1><p class="page-subtitle">属于你的空间，随时打开，慢慢记录。</p></div></header>
    <section class="settings-section"><h2>我的空间</h2><div class="panel">
      <div class="profile-row"><span class="profile-avatar">{{ initial }}</span><div><strong>{{ user.nickname }}</strong><p>记录保存在这台电脑</p></div><span class="local-badge">本地个人版</span></div>
      <form class="nickname-form" @submit.prevent="saveName"><label for="personal-name">怎么称呼你</label><div><input id="personal-name" v-model="nickname" maxlength="50" placeholder="写下你的昵称" :disabled="saving || loading || restoreLocked || Boolean(error)" /><button v-if="nicknameDirty" type="button" class="secondary-button" :disabled="saving || restoreLocked" @click="nickname = user.nickname">撤销修改</button><button class="secondary-button" :disabled="saving || loading || restoreLocked || Boolean(error) || !nickname.trim()">{{ saving ? '正在保存…' : '保存昵称' }}</button></div></form>
    </div></section>
    <div v-if="error" class="error-banner" role="alert"><span>{{ error }}</span><button @click="load">重试</button></div>
    <section class="settings-section"><h2>数据与备份</h2><div class="panel">
      <div class="setting-row"><div><strong>本机保存</strong><p>日记、待办和打卡保存到独立的数据文件，更新程序后会继续保留。</p></div><el-icon><Monitor /></el-icon></div>
      <div class="path-row"><span>数据文件</span><code>{{ loading ? '正在读取…' : info.dataPath || (info.dataRoot ? `当前数据文件不可读；数据目录：${info.dataRoot}` : '暂时无法读取路径') }}</code><button class="secondary-button" :disabled="opening || restoreLocked" @click="openFolder">{{ opening ? '正在打开…' : '打开数据文件夹' }}</button></div>
      <div class="setting-row backup-row"><div><strong>留一份备份</strong><p>每次保存都会保留上一版；也可以另外创建一份完整备份。</p></div><button class="secondary-button" :disabled="backingUp || loading || restoreLocked || Boolean(info.storageError)" @click="backup">{{ backingUp ? '正在备份…' : '创建备份' }}</button></div>
      <p v-if="backupPath" class="backup-result" role="status">完整备份清单（恢复时选择）：<code>{{ manifestPath }}</code><br>日记备份：<code>{{ backupPath }}</code><br>清单与分析备份：<code>{{ learningBackupPath }}</code><br>请将这三份文件保留在同一目录。</p>
    </div><p class="quiet-note">换电脑前，请另存一份数据文件夹。本地记录不会自动同步到其他设备。</p></section>
    <RestorePanel :drafts="drafts" :busy="loading || saving || backingUp || Boolean(aiEditor?.loading) || Boolean(aiEditor?.editingBusy)" @lock-change="restoreLocked = $event" />
    <AISettings v-if="!info.storageError" ref="aiEditor" :blocked="restoreLocked" />
    <section class="settings-section"><h2>关于</h2><div class="panel"><div class="setting-row"><span>拾日 · 学习记事本</span><span class="version">本地个人版</span></div></div><p class="quiet-note">打开即用，无需账号。用一页日记、一份清单，收好自己的积累。</p></section>
  </div></div>
</template>
<script setup>
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { confirmUnsaved } from '@/utils/unsaved-confirm.mjs'
import { useUserStore } from '@/store/user'
import { personalApi } from '@/api/local'
import AISettings from '@/components/AISettings.vue'
import RestorePanel from '@/components/RestorePanel.vue'
const user = useUserStore()
const nickname = ref(user.nickname)
const initial = computed(() => (user.nickname || '我').slice(0, 1))
const info = ref({})
const loading = ref(true)
const saving = ref(false)
const backingUp = ref(false)
const opening = ref(false)
const error = ref('')
const backupPath = ref('')
const learningBackupPath = ref('')
const manifestPath = ref(''), aiEditor = ref(null), restoreLocked = ref(false)
const nicknameDirty = computed(() => !loading.value && !error.value && nickname.value !== user.nickname)
const drafts = computed(() => [...(nicknameDirty.value ? ['昵称'] : []), ...(aiEditor.value?.dirty ? ['AI 配置'] : [])])
async function load() {
  loading.value = true; error.value = ''
  try {
    const [settingsResult, infoResult] = await Promise.allSettled([personalApi.getSettings({ silent: true }), personalApi.info({ silent: true })])
    if (infoResult.status === 'fulfilled') info.value = infoResult.value
    if (settingsResult.status === 'rejected') throw settingsResult.reason
    if (infoResult.status === 'rejected') throw infoResult.reason
    nickname.value = settingsResult.value.nickname
    user.nickname = nickname.value
  } catch (reason) { error.value = reason.message || '本机数据暂时无法读取，请重试。' }
  finally { loading.value = false }
}
async function saveName() {
  if (saving.value || restoreLocked.value || !nickname.value.trim() || error.value) return
  saving.value = true
  try { await user.saveLocalProfile(nickname.value.trim()); nickname.value = user.nickname; ElMessage.success('昵称已保存') }
  catch { /* Local request displays a failure and keeps the input. */ }
  finally { saving.value = false }
}
async function backup() {
  if (backingUp.value || restoreLocked.value || info.value.storageError) return
  backingUp.value = true
  try { const result = await personalApi.backup(); backupPath.value = result.filePath; learningBackupPath.value = result.learningPath; manifestPath.value = result.manifestPath; ElMessage.success('日记与学习清单备份已创建') }
  catch { /* Retain the current page and previous backup path. */ }
  finally { backingUp.value = false }
}
async function openFolder() {
  if (opening.value || restoreLocked.value) return
  opening.value = true
  try { await personalApi.openFolder() } catch { /* Local request displays the error. */ }
  finally { opening.value = false }
}
function beforeUnload(event) { if (nicknameDirty.value || saving.value) { event.preventDefault(); event.returnValue = '' } }
onBeforeRouteLeave(async () => { if (restoreLocked.value || saving.value) return false; if (!nicknameDirty.value) return true; try { await confirmUnsaved(ElMessageBox.confirm, '昵称尚未保存，离开会放弃这次输入。', '保留修改？', { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }); return true } catch { return false } })
onMounted(() => { load(); window.addEventListener('beforeunload', beforeUnload) })
onBeforeUnmount(() => window.removeEventListener('beforeunload', beforeUnload))
</script>
<style scoped>
.settings-inner { max-width: 760px; margin: 0 auto; }
.settings-section { margin-top: 28px; }
.settings-section h2 { font-size: 12px; font-weight: 500; color: var(--muted); margin: 0 0 10px 4px; }
.profile-row { display: flex; align-items: center; gap: 15px; padding: 24px; }
.profile-avatar { display: grid; place-items: center; height: 45px; width: 45px; flex-shrink: 0; border-radius: 50%; background: #e8ecdf; color: #7f8a66; font-size: 19px; }
.profile-row strong { font-size: 15px; font-weight: 500; overflow-wrap: anywhere; }
.profile-row p, .setting-row p { margin-top: 7px; font-size: 12px; color: var(--muted); line-height: 1.8; }
.local-badge { margin-left: auto; flex-shrink: 0; font-size: 11px; color: var(--green); background: #f0f4ea; border-radius: 5px; padding: 5px 8px; }
.nickname-form, .path-row { padding: 20px 24px; border-top: 1px solid var(--line); font-size: 12px; }
.nickname-form > div { display: flex; gap: 12px; margin-top: 10px; }
.nickname-form input { flex: 1; min-width: 0; border: 1px solid var(--line); border-radius: 8px; padding: 10px 12px; color: var(--text); background: var(--bg); }
.nickname-form button { flex-shrink: 0; }
.setting-row { display: flex; align-items: center; justify-content: space-between; gap: 24px; padding: 20px 24px; font-size: 13px; }
.setting-row strong { font-weight: 500; }
.setting-row > .el-icon { color: var(--green); font-size: 22px; flex-shrink: 0; }
.backup-row { border-top: 1px solid var(--line); }
.backup-row button { flex-shrink: 0; }
.path-row code { display: block; margin: 10px 0 14px; overflow-wrap: anywhere; white-space: pre-wrap; font-size: 12px; color: var(--muted); line-height: 1.8; }
.backup-result { margin: 0 24px 22px; font-size: 12px; color: var(--green); line-height: 1.8; overflow-wrap: anywhere; }
.backup-result code { font: inherit; }
.quiet-note { font-size: 12px; color: var(--muted); line-height: 1.8; margin: 12px 4px; }
.version { color: var(--muted); font-size: 12px; }
</style>
