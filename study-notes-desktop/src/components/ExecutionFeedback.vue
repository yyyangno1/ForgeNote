<template>
  <el-dialog v-model="open" :title="mode === 'history' ? '执行历史' : target ? '纠正执行记录' : '记录执行结果'" width="min(540px, 94vw)" :close-on-click-modal="false" :close-on-press-escape="!submitting" :show-close="!submitting" :before-close="close">
    <p class="feedback-task">{{ context?.title }}</p>
    <template v-if="mode === 'history'">
      <p class="feedback-note">显示每个原动作的最新有效内容。纠正追加修订，不改写原历史；累计用时不会把修订重复相加。</p>
      <p v-if="!history.length" class="feedback-note">尚无执行事件。已有状态仍保留；历史发生时间和实际用时未知，不由创建时间补齐。</p>
      <ol v-else class="feedback-history"><li v-for="row in historyPage" :key="row.operationId">
        <div class="history-heading"><strong>{{ executionLabels[row.kind] }}</strong><button type="button" :disabled="blocked" @click="correct(row)">纠正这条记录</button></div>
        <p>{{ displayTime(row.content.happenedAt) }}<span v-if="row.content.plannedDate"> · 改期至 {{ row.content.plannedDate }}</span></p>
        <p>{{ Object.hasOwn(row.content, 'actualMinutes') ? row.content.actualMinutes === null ? '实际用时：明确未知' : '累计实际：' + row.content.actualMinutes + ' 分钟' : '这次事件未覆盖更早的实际用时' }}</p>
        <p v-if="row.content.reason" class="feedback-reason">{{ row.content.reason }}</p><small v-if="row.correctionCount">已纠正 {{ row.correctionCount }} 次</small>
      </li></ol>
      <div v-if="history.length > 20" class="feedback-pagination"><button :disabled="page === 1" @click="page--">上一页</button><span>{{ page }} / {{ Math.ceil(history.length / 20) }}</span><button :disabled="page * 20 >= history.length" @click="page++">下一页</button></div>
      <div class="feedback-footer"><button class="secondary-button" @click="close()">关闭历史</button><button class="primary-button" :disabled="blocked" @click="newForm()">记录新的结果</button></div>
    </template>
    <form v-else class="feedback-form" @submit.prevent="submit">
      <label>执行动作<select v-model="form.kind" :disabled="blocked || Boolean(target)"><option v-for="kind in actions" :key="kind" :value="kind">{{ executionLabels[kind] }}</option></select></label>
      <label v-if="form.kind === 'postpone'">改期日期<input v-model="form.plannedDate" type="date" :disabled="blocked" required></label>
      <label>发生时间（北京时间，可留空表示未知）<input v-model="form.happenedAt" type="datetime-local" step="0.001" :disabled="blocked"></label>
      <label>累计实际用时<select v-model="form.actualMode" :disabled="blocked"><option v-if="form.kind !== 'report'" value="keep">{{ target ? '此事件不覆盖更早记录' : '保持原记录，不填写新值' }}</option><option value="unknown">明确设为未知</option><option value="value">填写累计实际分钟</option></select></label>
      <label v-if="form.actualMode === 'value'">累计实际分钟<input v-model="form.actualMinutes" type="number" min="0" max="1000000" step="1" placeholder="0 表示明确零分钟" :disabled="blocked" required></label>
      <label>理由（可选）<textarea v-model="form.reason" rows="3" maxlength="1000" :disabled="blocked" placeholder="只记录你愿意留下的说明。"></textarea></label>
      <p class="feedback-note">实际值是这件任务累计用时，不是本次新增分钟。预计用时不会自动填入；独立待办副本不会随此修改。{{ target ? '纠正替换原动作的完整内容，不改变动作类型。' : '' }}</p>
      <p v-if="error" class="feedback-error" role="alert">{{ error }}</p>
      <div class="feedback-footer"><button class="secondary-button" type="button" :disabled="blocked" @click="close()">取消编辑</button><button class="primary-button" :disabled="blocked">{{ blocked ? '正在保存…' : target ? '保存纠正' : '保存执行结果' }}</button></div>
    </form>
  </el-dialog>
</template>
<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { ElMessageBox } from 'element-plus'
import { confirmUnsaved } from '@/utils/unsaved-confirm.mjs'
import { executionStatus, executionLabels, toBeijingInput, feedbackRequest, executionHistory } from '@/utils/execution-ui.mjs'
const props = defineProps({ busy: Boolean })
const emit = defineEmits(['submit'])
const open = ref(false), mode = ref('form'), context = ref(null), target = ref(null), page = ref(1), error = ref(''), submitting = ref(false), attempted = ref(false)
const baseline = ref(''), operationId = ref(''), openedAt = ref('')
const form = reactive({ kind: 'complete', happenedAt: '', actualMode: 'keep', actualMinutes: '', reason: '', plannedDate: '' })
const blocked = computed(() => props.busy || submitting.value)
const dirty = computed(() => open.value && mode.value === 'form' && (attempted.value || baseline.value !== JSON.stringify(form)))
const history = computed(() => executionHistory(context.value?.execution))
const historyPage = computed(() => history.value.slice((page.value - 1) * 20, page.value * 20))
const actions = computed(() => target.value ? [target.value.kind] : executionStatus(context.value || {}) === 'pending' ? ['complete', 'cancel', 'postpone', 'report'] : ['reopen', 'report'])
watch(() => form.kind, kind => { if (kind === 'report' && form.actualMode === 'keep') form.actualMode = 'value' }, { flush: 'sync' })
function displayTime(iso) { return iso ? toBeijingInput(iso).replace('T', ' ') + '（北京时间）' : '发生时间未知' }
function startForm(row = null) {
  target.value = row; openedAt.value = new Date().toISOString(); operationId.value = crypto.randomUUID(); attempted.value = false; submitting.value = false; error.value = ''; mode.value = 'form'
  const content = row?.content
  const kind = row?.kind || (executionStatus(context.value) === 'pending' ? 'complete' : 'report')
  Object.assign(form, { kind, happenedAt: toBeijingInput(content ? content.happenedAt : openedAt.value), actualMode: content && Object.hasOwn(content, 'actualMinutes') ? content.actualMinutes === null ? 'unknown' : 'value' : kind === 'report' ? 'value' : 'keep', actualMinutes: content?.actualMinutes ?? '', reason: content?.reason || '', plannedDate: content?.plannedDate || context.value.date || '' })
  baseline.value = JSON.stringify(form)
}
function openTask(task, historyMode = false) {
  if (blocked.value || dirty.value) return
  context.value = JSON.parse(JSON.stringify(task)); target.value = null; page.value = 1; error.value = ''; attempted.value = false
  if (historyMode) mode.value = 'history'; else startForm()
  open.value = true
}
function newForm() { if (!blocked.value) startForm() }
function correct(row) { if (!blocked.value) startForm(row) }
async function close(done) {
  if (submitting.value) return
  if (dirty.value) {
    try { await confirmUnsaved(ElMessageBox.confirm, '仍有未保存或未确认的执行记录。放弃本次编辑不会撤回已经成功保存的请求。', '保留这次修改？', { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }) } catch { return }
  }
  discard(); if (typeof done === 'function') done()
}
function discard() { open.value = false; attempted.value = false; submitting.value = false; error.value = ''; context.value = null; target.value = null }
function submit() {
  if (blocked.value) return
  try {
    const request = feedbackRequest({ task: context.value, form, target: target.value, openedAt: openedAt.value, operationId: operationId.value })
    attempted.value = true; submitting.value = true; error.value = ''
    emit('submit', request)
  } catch (failure) { error.value = failure.message }
}
defineExpose({ openTask, hasUnsaved: () => dirty.value, isSubmitting: () => submitting.value, discard, complete: discard, failure: message => { submitting.value = false; error.value = (message || '保存未成功。') + ' 表单及原版本已保留，未自动覆盖新修改。' } })
</script>
<style scoped>
.feedback-task { font-size:14px; color:var(--text); line-height:1.7; margin:0 0 16px; overflow-wrap:anywhere; }
.feedback-note { color:var(--muted); font-size:12px; line-height:1.8; margin:12px 0; }
.feedback-form label { display:flex; flex-direction:column; gap:8px; font-size:12px; margin:16px 0; }
.feedback-form input,.feedback-form select,.feedback-form textarea { width:100%; box-sizing:border-box; border:1px solid var(--line); border-radius:7px; padding:10px; background:#fcfbf7; font:inherit; color:var(--text); }
.feedback-form textarea { resize:vertical; }.feedback-footer { display:flex; justify-content:flex-end; flex-wrap:wrap; gap:10px; margin-top:22px; }.feedback-error { color:#a65345; font-size:12px; line-height:1.8; }
.feedback-history { list-style:none; margin:16px 0; padding:0; }.feedback-history li { border-bottom:1px solid var(--line); padding:16px 0; font-size:12px; line-height:1.9; }.history-heading { display:flex; justify-content:space-between; gap:10px; }.history-heading strong { font-weight:500; }.history-heading button,.feedback-pagination button { border:0; background:transparent; color:var(--accent); font:inherit; }.feedback-history p,.feedback-history small { color:var(--muted); }.feedback-reason { white-space:pre-wrap; overflow-wrap:anywhere; }.feedback-pagination { display:flex; justify-content:center; align-items:center; gap:16px; font-size:12px; }
</style>
