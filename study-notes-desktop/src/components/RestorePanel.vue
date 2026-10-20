<template>
  <section class="restore-section" aria-labelledby="restore-heading">
    <h2 id="restore-heading">从备份恢复</h2>
    <div class="panel restore-panel">
      <div class="restore-intro"><div><strong>把一份完整记录，带回这里</strong><p>选择 <code>backup-…json</code> 清单，同目录的日记与清单文件也须保留。先预览，确认后才替换本机资料。</p></div><button class="secondary-button" :disabled="working || Boolean(preview) || needsReload || busy" @click="choose">{{ phase === 'choosing' ? '正在校验…' : '选择备份' }}</button></div>
      <p v-if="error" class="restore-error" role="alert">{{ error }}</p>
      <p v-if="history" class="restore-history" role="status">{{ historyText }}<span v-if="history.auditWarning"> {{ history.auditWarning }}</span></p>
      <div v-if="preview" class="restore-preview" aria-label="恢复备份预览">
        <p class="restore-file">{{ preview.fileName }}</p><p class="quiet">备份时间：{{ preview.summary.backupCreatedAt ? dayjs(preview.summary.backupCreatedAt).format('YYYY/M/D HH:mm') : '未知' }} · 有效期约 {{ Math.ceil(preview.expiresInMs / 60000) }} 分钟</p>
        <dl class="restore-counts"><div><dt>日记</dt><dd>{{ preview.summary.diaries }}</dd></div><div><dt>待办</dt><dd>{{ preview.summary.todos }}</dd></div><div><dt>打卡</dt><dd>{{ preview.summary.checkins }}</dd></div><div><dt>学习任务</dt><dd>{{ preview.summary.tasks }}</dd></div></dl>
        <ul class="restore-scope"><li>整体替换日记、待办、打卡、清单和偏好，不是合并导入。</li><li>人工修改与历史完成状态保留；{{ preview.summary.unverifiedActions }} 条事项待核验，{{ preview.summary.releasedSchedules }} 条旧自动排程转为建议。</li><li>不导入 API Key 或启用备份服务配置；未完成的分析不会续跑。历史分析需重新分析后再规划。</li><li>替换前会保留当前原件；磁盘或权限不足时停止。独立备份和历史恢复副本不会删除。</li></ul>
        <p class="quiet">格式：记录 v{{ preview.summary.notesVersion }} · 清单 v{{ preview.summary.learningVersion }}。摘要校验不证明备份作者身份，请只恢复你认可的文件。</p>
        <p v-if="drafts.length" class="draft-warning" role="alert">{{ drafts.join('、') }}尚未保存。请先保存或撤销修改，再恢复；当前输入不会自动丢弃。</p>
        <p v-else-if="busy" class="draft-warning" role="status">请等待当前保存或分析结束，再确认恢复。</p>
        <label class="restore-ack"><input v-model="acknowledged" type="checkbox" :disabled="working || needsReload">我已了解：这会整体替换本机资料，原件将另行保留。</label>
        <div class="restore-actions"><button class="secondary-button" :disabled="phase === 'cancelling' || needsReload" @click="cancel">{{ working ? '取消操作' : '取消预览' }}</button><button class="primary-button" :disabled="!acknowledged || working || needsReload || busy || drafts.length > 0" @click="confirm">恢复这份备份</button></div>
      </div>
      <p v-if="phase === 'confirming'" class="restore-progress" role="status">正在保留原件并恢复，暂不能编辑或离开此页。请勿重复操作。</p>
      <p v-if="phase === 'reloading'" class="restore-progress" role="status">正在重新打开页面…</p>
      <div v-if="needsReload && phase !== 'reloading'" class="restore-reopen" role="status"><p>{{ resultText }}</p><button class="primary-button" :disabled="busy || drafts.length > 0" @click="reload">重新打开</button></div>
    </div>
  </section>
</template>
<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import dayjs from 'dayjs'
import { restoreApi } from '@/api/restore'
const props = defineProps({ drafts: { type: Array, default: () => [] }, busy: Boolean })
const emit = defineEmits(['lock-change'])
const phase = ref('idle'), preview = ref(null), acknowledged = ref(false), error = ref(''), history = ref(null), outcome = ref(null), needsReload = ref(false)
const working = computed(() => ['choosing', 'confirming', 'cancelling', 'reloading'].includes(phase.value))
const historyText = computed(() => {
  if (history.value?.status === 'history-multiple') return '检测到多次已有结果的恢复记录；请以当前页面资料为准。'
  if (history.value?.status === 'history-unconfirmed') return '存在未确认的恢复记录；请核对当前资料，不要直接重复恢复。'
  if (history.value?.historical) return history.value.committed === true ? '该次恢复的历史记录为已提交；当前显示的是本机现有资料。' : history.value.committed === false ? '该次恢复的历史记录为未提交；请以当前资料为准。' : '恢复历史未确认最终状态；请核对资料，不要直接重复恢复。'
  return history.value?.committed === true ? needsReload.value ? '资料已切换，旧页面尚待重新打开。' : '上次恢复已切换资料，当前页面已重新读取。' : history.value?.committed === 'unknown' ? '上次恢复中断，未确认最终状态；请核对当前资料，不要直接重复恢复。' : '上次恢复没有确认提交新资料，已有原件仍保留。'
})
const resultText = computed(() => outcome.value?.committed === true ? '资料已切换。请重新打开以读取新记录，不能在旧页面继续编辑。' : outcome.value?.committed === 'unknown' ? '恢复未确认最终状态。请重新打开检查当前资料，不要重复恢复。' : '新资料未确认提交。旧页面会话已更新，请重新打开后检查。')
let alive = true, revision = 0, timer, reloadTimer, allowReload = false
watch(() => phase.value === 'confirming' || phase.value === 'cancelling' || phase.value === 'reloading' || needsReload.value, value => emit('lock-change', value), { flush: 'sync' })
async function choose() {
  if (working.value || preview.value || needsReload.value || props.busy) return
  const ticket = ++revision; phase.value = 'choosing'; error.value = ''; acknowledged.value = false
  try { const value = await restoreApi.choose(); if (alive && ticket === revision) preview.value = value.cancelled ? null : value }
  catch (reason) { if (alive && ticket === revision) error.value = reason.message }
  finally { if (alive && ticket === revision) phase.value = preview.value ? 'preview' : 'idle' }
}
async function cancel() {
  if (phase.value === 'cancelling' || needsReload.value) return
  const ticket = ++revision; phase.value = 'cancelling'; error.value = ''
  try {
    const value = await restoreApi.cancel(preview.value ? { token: preview.value.token } : undefined)
    if (!alive || ticket !== revision) return
    preview.value = null; acknowledged.value = false; outcome.value = value; needsReload.value = Boolean(value.reloadRequired); phase.value = needsReload.value ? 'result' : 'idle'
    if (needsReload.value) await reload()
  } catch (reason) { if (alive && ticket === revision) { error.value = reason.message; phase.value = 'preview' } }
}
async function confirm() {
  if (!preview.value || !acknowledged.value || working.value || needsReload.value || props.busy || props.drafts.length) return
  const ticket = ++revision; phase.value = 'confirming'; error.value = ''
  try {
    const value = await restoreApi.confirm({ token: preview.value.token, acknowledged: true })
    if (!alive || ticket !== revision) return
    outcome.value = value; needsReload.value = Boolean(value.reloadRequired); error.value = value.auditWarning || value.error || ''; phase.value = needsReload.value ? 'result' : 'preview'
    if (needsReload.value) await reload()
  } catch (reason) { if (alive && ticket === revision) { error.value = reason.message; phase.value = 'preview' } }
}
async function reload() {
  if (!alive || props.drafts.length || props.busy) return
  allowReload = true; phase.value = 'reloading'
  try {
    await restoreApi.reload()
    reloadTimer = setTimeout(() => { if (alive) { allowReload = false; phase.value = 'result'; error.value = '页面尚未重载。请处理未保存修改后，再点击重新打开。' } }, 2500)
  } catch (reason) { if (alive) { allowReload = false; phase.value = 'result'; error.value = reason.message } }
}
async function poll() {
  try {
    const status = await restoreApi.status()
    if (!alive) return
    history.value = status.lastOutcome
    if (!working.value && status.needsReload) { needsReload.value = true; phase.value = 'result' }
  } catch (reason) { if (alive && !error.value) error.value = reason.message }
}
function beforeUnload(event) { if (!allowReload && (phase.value === 'confirming' || phase.value === 'cancelling' || needsReload.value)) { event.preventDefault(); event.returnValue = '' } }
onBeforeRouteLeave(async () => {
  if (phase.value === 'confirming' || phase.value === 'cancelling' || needsReload.value) return false
  if (preview.value || phase.value === 'choosing') { await cancel(); return phase.value === 'idle' }
  return true
})
onMounted(() => { poll(); timer = setInterval(poll, 1000); window.addEventListener('beforeunload', beforeUnload) })
onBeforeUnmount(() => { alive = false; revision++; clearInterval(timer); clearTimeout(reloadTimer); window.removeEventListener('beforeunload', beforeUnload); emit('lock-change', false); if (preview.value && !needsReload.value) restoreApi.cancel({ token: preview.value.token }).catch(() => {}) })
</script>
<style scoped>
.restore-section { margin-top: 28px; }.restore-section h2 { font-size: 12px; font-weight: 500; color: var(--muted); margin: 0 0 10px 4px; }.restore-intro { display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 22px 24px; }.restore-intro strong { font-size: 13px; font-weight: 500; }.restore-intro p,.quiet,.restore-scope { color: var(--muted); font-size: 12px; line-height: 1.9; margin-top: 9px; }.restore-intro button { flex-shrink: 0; }.restore-preview { border-top: 1px solid var(--line); padding: 22px 24px; }.restore-file { font-size: 12px; overflow-wrap: anywhere; }.restore-counts { display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin: 20px 0; }.restore-counts div { background: var(--bg); border-radius: 8px; padding: 12px; }.restore-counts dt { font-size: 11px; color: var(--muted); }.restore-counts dd { margin: 7px 0 0; font-size: 19px; }.restore-scope { padding-left: 19px; }.restore-scope li { margin: 6px 0; }.restore-ack { display: flex; align-items: flex-start; gap: 9px; margin-top: 20px; font-size: 12px; line-height: 1.7; }.restore-ack input { flex-shrink: 0; margin-top: 4px; accent-color: var(--accent); }.restore-actions { display: flex; justify-content: flex-end; gap: 10px; margin-top: 20px; }.restore-error,.draft-warning { color: #a27451; font-size: 12px; line-height: 1.9; }.restore-error { padding: 0 24px 18px; margin: 0; }.restore-history,.restore-progress,.restore-reopen { margin: 0; padding: 0 24px 20px; color: var(--muted); font-size: 12px; line-height: 1.9; }.restore-reopen button { margin-top: 12px; }@media(max-width:1050px) { .restore-intro { align-items: flex-start; flex-direction: column; }.restore-counts { grid-template-columns: repeat(2, 1fr); } }
</style>
