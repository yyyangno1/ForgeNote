<template>
  <div ref="pageElement" class="page-container learning-page"><div class="learning-inner">
    <header class="page-header"><div><span class="eyebrow">把想做的，慢慢变成做过的。</span><h1 class="page-title">学习清单</h1><p class="page-subtitle">从记录里找到下一步，把节奏留在自己手里。</p></div><button class="primary-button" :disabled="working || loading" @click="analyze"><el-icon><MagicStick /></el-icon>{{ working ? stageLabel : '分析并规划' }}</button></header>
    <div v-if="loadError" class="error-banner" role="alert"><span>{{ loadError }}</span><button @click="load">重试</button></div>
    <div v-if="operationError" class="error-banner" role="alert"><span>{{ operationError }}</span><button @click="operationError = ''">收起</button></div>
    <div v-if="!loading && !loadError && !state.config?.ready" class="setup-note"><el-icon><Connection /></el-icon><span>清单可以直接使用。想从日记中整理内容，请先配置 AI。</span><RouterLink to="/settings">前往设置 <el-icon><ArrowRight /></el-icon></RouterLink></div>
    <p v-if="!loading && state.config?.ready" class="preview-note">分析服务：{{ aiEndpoint }} · {{ state.config.model }}。点击分析才发送所选日记片段、部分待办（含完成标题）、方向与补充；历史完成状态仅在本机核对。</p>
    <div v-if="analyzing" class="progress-note" role="status"><el-icon class="is-loading"><Loading /></el-icon><span>{{ stageLabel }}，现有记录与手动修改会保留。</span><button type="button" @click="cancel">取消分析</button></div>
    <div v-if="loading" class="empty-state">正在打开学习清单…</div>
    <template v-else-if="!loadError">
      <section v-if="state.pending" class="question-card" aria-labelledby="direction-question">
        <span class="question-eyebrow">有一个方向，想听听你的想法</span><h2 id="direction-question">{{ state.pending.question.text }}</h2><p>{{ state.pending.question.reason }}</p>
        <div class="question-options"><label v-for="option in state.pending.question.options" :key="option"><input v-model="answer" type="radio" name="analysis-answer" :value="option" :disabled="working"><span>{{ option }}</span></label></div>
        <label for="direction-answer" class="field-label">也可以输入自己的学习方向</label><input id="direction-answer" v-model="customAnswer" maxlength="200" placeholder="例如：做一个能上线的个人博客" :disabled="working" @input="answer = ''">
        <div class="question-footer"><details><summary>为什么问这个？查看记录依据</summary><SourceQuotes :sources="state.pending.question.sources" /></details><button class="primary-button" :disabled="working || !(customAnswer.trim() || answer)" @click="continueAnalysis">按此方向继续</button></div>
      </section>
      <div class="planning-layout">
        <div class="main-column">
          <section class="checklist-area" aria-labelledby="checklist-title">
            <header class="area-header"><div class="area-title"><span class="area-icon"><el-icon><Tickets /></el-icon></span><div><h2 id="checklist-title">我的学习清单</h2><p>{{ remaining }} 件待完成 · {{ state.tasks.length }} 件积累</p></div></div><button class="icon-button" aria-label="添加学习任务" title="添加学习任务" :disabled="working" @click="editTask()"><el-icon><Plus /></el-icon></button></header>
            <div class="view-switch" role="group" aria-label="清单视图"><button :class="{ active: view === 'list' }" :aria-pressed="view === 'list'" @click="view = 'list'">学习清单</button><button :class="{ active: view === 'plan' }" :aria-pressed="view === 'plan'" @click="view = 'plan'">每日计划</button><label class="status-filter">执行状态<select v-model="statusFilter" aria-label="执行状态筛选"><option value="all">全部</option><option value="pending">待进行</option><option value="completed">已完成</option><option value="cancelled">已取消</option></select></label></div>
            <div v-if="!visibleTasks.length" class="reserved-content"><span class="empty-icon"><el-icon><List /></el-icon></span><h3>{{ state.tasks.length ? '当前视图没有对应事项' : '从一件小事开始。' }}</h3><p>{{ view === 'plan' ? '只有待进行事项进入每日计划，完成和取消记录可在学习清单查看。' : '可以切换执行状态查看历史，或手动添加下一件小事。' }}</p><button class="secondary-button" :disabled="working" @click="editTask()"><el-icon><Plus /></el-icon>添加学习任务</button></div>
            <div v-else class="task-groups"><section v-for="group in taskGroups" :key="group.label" class="task-group"><h3 v-if="group.label" class="day-heading">{{ group.label }}<span>{{ group.tasks.filter(task => executionStatus(task) === 'pending').reduce((sum, task) => sum + (task.minutes || 0), 0) }} 预计分钟</span></h3><LearningTaskRow v-for="task in group.tasks" :key="task.id" :task="task" :disabled="working" @toggle="toggleTask(task)" @edit="editTask(task)" @import="importTask(task)" @feedback="openFeedback(task)" @history="openFeedback(task, true)" /></section></div>
            <footer class="area-footer"><span>内容可直接编辑，手动修改会保留。</span><button :disabled="working || !remaining" @click="schedule">安排到每日计划 <el-icon><Right /></el-icon></button></footer>
          </section>
          <section v-if="state.feedbackSummary" class="execution-overview" aria-label="清单执行概览">
            <div class="section-heading"><h2>清单执行概览</h2><span>全部任务 · 截至当前 · 无需 AI</span></div>
            <div class="execution-counts"><p>待进行<strong>{{ state.feedbackSummary.pending }}</strong></p><p>已完成<strong>{{ state.feedbackSummary.completed }}</strong></p><p>已取消<strong>{{ state.feedbackSummary.cancelled }}</strong></p><p>任务累计实际<strong>{{ state.feedbackSummary.knownMinutesTasks ? state.feedbackSummary.knownMinutes + ' 分钟' : '尚未记录' }}</strong></p></div>
            <p>{{ state.feedbackSummary.knownMinutesTasks }} 件有明确实际值，其中 {{ state.feedbackSummary.zeroMinuteTasks }} 件明确为 0；{{ state.feedbackSummary.unknownMinutesTasks }} 件实际用时未知。有效改期 {{ state.feedbackSummary.effectivePostponements }} 次。</p>
            <p>只累计每件任务最新有效值，纠正不重复相加。独立待办副本不计入这里；这是任务累计实际，不是每日总时长，不与日记时长相加。</p>
          </section>
          <div v-if="warnings.length" class="plan-warnings" role="status"><strong>安排时留意</strong><p v-for="warning in warnings" :key="warning">{{ warning }}</p></div>
          <section v-if="state.analysis" class="analysis-panel">
            <div class="section-heading"><h2>这次学习的回看</h2><span>{{ state.analysis.time ? dayjs(state.analysis.time).format('M月D日 HH:mm') : '历史时间未知' }}</span></div>
            <p class="analysis-range">{{ state.analysis.from }} — {{ state.analysis.to }} · {{ state.analysis.inputSources.filter(source => source.kind === 'diary').length }} 篇日记 · {{ state.analysis.inputSources.filter(source => source.kind === 'todo').length }} 条待办</p>
            <p v-if="state.analysis.truncated" class="inline-warning">记录较长，AI 仅参考了部分内容；所有未完成待办仍参与本地清单与排程。可缩小日期范围后再分析。</p>
            <p v-if="state.analysis.restoreHistorical" class="inline-warning">这是从备份恢复的历史分析，尚未重新分析，不会自动续跑或生成新计划。</p>
            <p v-else-if="state.analysis.stale" class="inline-warning">记录范围或来源已变化。以下是当时的分析，请重新分析以使用最新内容。</p>
            <p v-if="state.analysis.taskStateStale" class="inline-warning">清单或执行反馈已调整，或这份历史分析未保存清单版本。下文不能代表当前执行情况，请以上方执行概览为准。</p>
            <p v-if="state.analysis.planDirection !== undefined && state.analysis.planDirection !== state.preferences.direction" class="inline-warning">学习方向已变化，现有复盘与计划尚未重新生成。</p>
            <p v-if="state.analysis.recordedDuration?.minutes !== null && state.analysis.recordedDuration?.minutes !== undefined" class="duration-note">本次 {{ state.analysis.recordedDuration.days }} 天有明确时长记录，中位时长 {{ state.analysis.recordedDuration.minutes }} 分钟。未记录的日期不计入。</p><p v-if="state.analysis.review" class="review-text">{{ state.analysis.review }}</p><p v-if="state.analysis.suggestion" class="suggestion-text">{{ state.analysis.suggestion }}</p>
            <details class="evidence-details"><summary>事实与依据 · {{ state.analysis.facts.length }} 条</summary><div v-for="fact in state.analysis.facts" :key="fact.id" class="fact-item"><p>{{ fact.text }}<span v-if="fact.minutes !== null" class="minutes-label">记录时长 {{ fact.minutes }} 分钟</span></p><SourceQuotes :sources="fact.sources" /></div><div v-for="(observation, index) in state.analysis.observations" :key="index" class="fact-item"><span class="observation-label">观察</span><p>{{ observation.text }}</p><p v-if="observation.uncertainty" class="uncertainty">{{ observation.uncertainty }}</p><SourceQuotes :sources="observation.sources" /></div><p v-if="!state.analysis.facts.length && !state.analysis.observations.length" class="uncertainty">本次没有提取到足够有依据的事实。</p></details>
            <label for="analysis-supplement" class="field-label">补充想法 <span>可选，重新规划时会参考</span></label><textarea id="analysis-supplement" v-model="supplement" maxlength="3000" rows="3" placeholder="例如：这周先把基础补齐，暂时不加新技术。" :disabled="working"></textarea>
            <div class="analysis-actions"><button class="secondary-button" :disabled="working || !supplementDirty" @click="saveSupplement">保存补充</button><button class="secondary-button" :disabled="working || state.analysis.stale || Boolean(state.pending)" @click="replan">重新生成复盘与计划</button></div>
          </section>
          <details v-if="state.runs.length" class="run-history"><summary>最近分析记录</summary><div v-for="run in state.runs.slice(0, 10)" :key="run.id" class="run-row"><div><strong>{{ runLabels[run.status] || run.status }}</strong><span>{{ dayjs(run.time).format('M月D日 HH:mm') }} · {{ run.model || '未配置模型' }}</span><p v-if="run.error">{{ run.error }}</p></div><span>{{ (run.durationMs / 1000).toFixed(1) }} 秒<span v-if="run.tokens"> · {{ run.tokens }} tokens</span></span></div></details>
        </div>
        <aside class="direction-panel" aria-labelledby="direction-title">
          <span class="direction-eyebrow">从一个方向开始</span><h2 id="direction-title">想学些什么？</h2><p class="direction-description">选择一个方向，或写下你自己的想法。</p>
          <fieldset class="direction-options" :disabled="working"><legend class="sr-only">学习方向</legend><label v-for="option in directions" :key="option" :class="['direction-option', { selected: choice === option }]"><input v-model="choice" type="radio" name="learning-direction" :value="option"><span>{{ option }}</span></label><label :class="['direction-option', 'custom-option', { selected: choice === 'custom' }]"><input v-model="choice" type="radio" name="learning-direction" value="custom"><span>自定义学习方向</span></label><label for="custom-direction" class="sr-only">输入自己的学习方向</label><textarea id="custom-direction" v-model="customDirection" maxlength="200" rows="3" placeholder="例如：学习 Vue，完成个人博客" @input="choice = 'custom'"></textarea></fieldset>
          <div class="planning-preferences"><label>参考最近<select v-model.number="preferences.lookbackDays" :disabled="working"><option v-for="days in [3, 7, 14, 30]" :key="days" :value="days">{{ days }} 天记录</option></select></label><label>规划未来<select v-model.number="preferences.planDays" :disabled="working"><option v-for="days in [1, 3, 5, 7]" :key="days" :value="days">{{ days }} 天（从明天起）</option></select></label><label>每日学习上限<span class="number-field"><input v-model.number="preferences.dailyMinutes" type="number" min="10" max="720" step="5" :disabled="working" aria-label="每日学习上限" @input="preferences.useRecordedMinutes = false">分钟</span></label><label class="recorded-toggle"><input v-model="preferences.useRecordedMinutes" type="checkbox" :disabled="working">分析后参考记录中的时长</label><span class="field-label">每天可用时段</span><div class="time-fields"><input v-model="preferences.windowStart" type="time" aria-label="可用开始时间" :disabled="working"><span>—</span><input v-model="preferences.windowEnd" type="time" aria-label="可用结束时间" :disabled="working"></div></div>
          <button class="secondary-button save-preferences" :disabled="working || !preferencesDirty" @click="savePreferences">{{ preferencesDirty ? '保存规划偏好' : '偏好已保存' }}</button><p class="preview-note">分析时会保存当前偏好。小时长等细节可自行调整，只在整体方向不明确时提问。</p>
        </aside>
      </div>
      <p class="layout-caption">AI 是建议，节奏由你决定。计划日界按北京时间。点击分析才会发送所选记录；日常记录继续离线使用。</p>
    </template>
    <el-dialog v-model="editorOpen" :title="editingId ? '编辑学习任务' : '添加学习任务'" width="min(480px, 92vw)" :close-on-click-modal="false" :before-close="closeEditor">
      <form class="task-editor" @submit.prevent="saveTask"><label>任务内容<input v-model="taskForm.title" maxlength="500" placeholder="接下来想学什么？" required :disabled="working"></label><div class="editor-two"><label>预计分钟数<input v-model="taskForm.minutes" type="number" min="5" max="720" placeholder="暂不确定" :disabled="working"></label><label>优先级<select v-model.number="taskForm.priority" :disabled="working"><option :value="1">高</option><option :value="2">普通</option><option :value="3">低</option></select></label></div><div class="editor-two"><label>计划日期<input v-model="taskForm.date" type="date" :disabled="working"></label><label>开始时间<input v-model="taskForm.startTime" type="time" :disabled="working"></label></div><label>截止日期 <span>可选，不填写就不设定</span><input v-model="taskForm.deadline" type="date" :disabled="working"></label><label v-if="editingId && needsAdoption" class="recorded-toggle"><input v-model="adoptPersonal" type="checkbox">采纳为我的个人任务（不确认未填写的截止）</label><button v-if="editingId" type="button" class="secondary-button" :disabled="working" @click="releaseSchedule">交回自动安排日期与时间</button><p class="editor-note">只保护实际改动的字段；清空的值不会被自动填回。预计用时是计划安排，不会修改日记中的实际学习记录。加入待办后作为副本管理。</p><div class="editor-footer"><button v-if="editingId" type="button" class="delete-button" :disabled="working || deletePending" @click="deleteTask">删除任务</button><button type="button" class="secondary-button" :disabled="working" @click="closeEditor()">取消</button><button class="primary-button" :disabled="working || !taskForm.title.trim()">保存任务</button></div></form>
    </el-dialog>
    <ExecutionFeedback ref="feedbackDialog" :busy="working" @submit="saveFeedback" />
  </div></div>
</template>

<script setup>
import { computed, onMounted, onBeforeUnmount, reactive, ref, nextTick } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { confirmUnsaved } from '@/utils/unsaved-confirm.mjs'
import { useActionConfirm } from '@/composables/useActionConfirm'
import dayjs from 'dayjs'
import { learningApi } from '@/api/learning'
import LearningTaskRow from '@/components/LearningTaskRow.vue'
import SourceQuotes from '@/components/SourceQuotes.vue'
import ExecutionFeedback from '@/components/ExecutionFeedback.vue'
import { executionStatus } from '@/utils/execution-ui.mjs'
const state = ref({ tasks: [], runs: [], preferences: {}, config: {}, analysis: null, pending: null, active: null, warnings: [] })
const loading = ref(true), loadError = ref(''), operationError = ref(''), busy = ref(false), actionLabel = ref('正在整理'), view = ref('list'), statusFilter = ref('all'), feedbackDialog = ref(null)
const directions = ['完成一个完整的 Web 项目', '系统学习计算机网络', '继续探索，暂不固定方向']
const choice = ref(''), customDirection = ref(''), preferences = reactive({ lookbackDays: 7, planDays: 3, dailyMinutes: 60, useRecordedMinutes: true, windowStart: '19:00', windowEnd: '22:00' })
const savedPreferences = ref(''), supplement = ref(''), answer = ref(''), customAnswer = ref('')
const runLabels = { running: '分析中', success: '已完成', error: '未完成', cancelled: '已取消', interrupted: '已中断', awaiting_direction: '等待学习方向', insufficient_evidence: '依据不足，未生成新分析' }
const preferencesValue = () => ({ ...preferences, direction: choice.value === 'custom' ? customDirection.value.trim() : choice.value })
const preferencesDirty = computed(() => Boolean(savedPreferences.value) && savedPreferences.value !== JSON.stringify(preferencesValue()))
const supplementDirty = computed(() => supplement.value !== (state.value.analysis?.supplement || ''))
const working = computed(() => busy.value || Boolean(state.value.active))
const analyzing = computed(() => Boolean(state.value.active) || (busy.value && ['正在整理事实与任务', '正在生成复盘与计划'].includes(actionLabel.value)))
const stageLabel = computed(() => ({ extracting: '正在整理事实与任务', planning: '正在生成复盘与计划', testing: '正在测试 AI 连接' })[state.value.active?.stage] || actionLabel.value)
const remaining = computed(() => state.value.tasks.filter(task => executionStatus(task) === 'pending').length)
const visibleTasks = computed(() => state.value.tasks.filter(task => (statusFilter.value === 'all' || executionStatus(task) === statusFilter.value) && (view.value !== 'plan' || executionStatus(task) === 'pending')).slice().sort((a, b) => ({ pending: 0, completed: 1, cancelled: 2 })[executionStatus(a)] - ({ pending: 0, completed: 1, cancelled: 2 })[executionStatus(b)]))
const taskGroups = computed(() => {
  if (view.value === 'list') return [{ label: '', tasks: visibleTasks.value }]
  const dates = [...new Set(visibleTasks.value.map(task => task.date).filter(Boolean))].sort()
  const groups = dates.map(date => ({ label: dayjs(date).format('M月D日 · dddd'), tasks: visibleTasks.value.filter(task => task.date === date).sort((a, b) => (a.startTime || '99').localeCompare(b.startTime || '99')) }))
  const unscheduled = visibleTasks.value.filter(task => !task.date)
  if (unscheduled.length) groups.push({ label: '尚未安排日期', tasks: unscheduled })
  return groups
})
const warnings = computed(() => [...new Set([...(state.value.warnings || []), ...(state.value.analysis?.schedulingNotes || [])])])
const aiEndpoint = computed(() => { try { return new URL(state.value.config.baseUrl).host } catch { return '请检查配置' } })
const pageElement = ref(null)
let timer, alive = true
function apply(value, forcePreferences = false) {
  if ((value.viewSequence || 0) < (state.value.viewSequence || 0) || (value.revision || 0) < (state.value.revision || 0)) return
  const keepPreferences = !forcePreferences && preferencesDirty.value && savedPreferences.value
  const keepSupplement = supplementDirty.value
  const answeredDirection = Boolean(state.value.pending && !value.pending)
  state.value = value
  if (answeredDirection) nextTick(() => pageElement.value?.scrollTo(0, 0))
  if (!keepPreferences) {
    const { direction, ...rest } = value.preferences
    Object.assign(preferences, rest)
    choice.value = directions.includes(direction) || !direction ? direction : 'custom'
    customDirection.value = directions.includes(direction) ? '' : direction
    savedPreferences.value = JSON.stringify(preferencesValue())
  }
  if (!keepSupplement) supplement.value = value.analysis?.supplement || ''
}
async function load() { loading.value = true; loadError.value = ''; try { apply(await learningApi.getState(), true) } catch (error) { loadError.value = error.message } finally { loading.value = false } }
async function perform(action, label = '正在保存') {
  if (working.value) return false
  busy.value = true; actionLabel.value = label; operationError.value = ''
  try { const value = await action(); if (alive && value?.tasks) apply(value); return true }
  catch (error) { if (alive) { operationError.value = error.message; try { apply(await learningApi.getState()) } catch {} } return false }
  finally { busy.value = false }
}
async function persistPreferences() { const result = await learningApi.savePreferences(preferencesValue()); apply(result, true) }
async function savePreferences() { await perform(persistPreferences) }
async function analyze() { await perform(async () => { await persistPreferences(); return learningApi.analyze() }, '正在整理事实与任务') }
async function continueAnalysis() { await perform(async () => { await persistPreferences(); return learningApi.continueAnalysis({ direction: customAnswer.value.trim() || answer.value }) }, '正在生成复盘与计划') }
async function saveSupplement() { await perform(() => learningApi.saveSupplement({ text: supplement.value })) }
async function replan() { await perform(async () => { await persistPreferences(); if (supplementDirty.value) await learningApi.saveSupplement({ text: supplement.value }); return learningApi.replan() }, '正在生成复盘与计划') }
async function schedule() { const ok = await perform(async () => { await persistPreferences(); return learningApi.schedule() }); if (ok) view.value = 'plan' }
async function cancel() { try { await learningApi.cancel() } catch {} }
const quickOperations = new Map()
async function toggleTask(task) { const completed = executionStatus(task) === 'pending'; const key = JSON.stringify([task.id, task.taskRevision, completed]); if (!quickOperations.has(key)) { if (quickOperations.size >= 128) { operationError.value = '有较多尚未确认的清单操作，请先检查已保存结果。'; return }; quickOperations.set(key, crypto.randomUUID()) }; const ok = await perform(() => learningApi.toggleTask({ id: task.id, expectedTaskRevision: task.taskRevision, completed, operationId: quickOperations.get(key) })); if (ok) quickOperations.delete(key) }
function openFeedback(task, history = false) { if (!working.value) feedbackDialog.value?.openTask(task, history) }
async function saveFeedback(payload) { const ok = await perform(() => learningApi.recordFeedback(payload), '正在保存执行记录'); if (ok) { feedbackDialog.value?.complete(); ElMessage.success('执行记录已保存') } else feedbackDialog.value?.failure(operationError.value) }
async function importTask(task) { if (await perform(() => learningApi.importTask({ id: task.id }))) ElMessage.success('已加入待办，不会重复添加') }
const editorOpen = ref(false), editingId = ref(null), editorSnapshot = ref(''), editorRevision = ref(null), adoptPersonal = ref(false), editorOperation = ref(''), deleteOperation = ref(''), editorUnconfirmed = ref(false)
const needsAdoption = computed(() => { const task = state.value.tasks.find(row => row.id === editingId.value); return task && (!task.actionVerified || (task.stale && !task.manualTask) || task.legacyProtected) })
const taskForm = reactive({ title: '', minutes: '', date: '', startTime: '', deadline: '', priority: 2 })
const deletePending = ref(false)
const deleteContext = () => JSON.stringify([editorOpen.value, editingId.value, editorRevision.value, editorOperation.value, deleteOperation.value, state.value.tasks.find(task => task.id === editingId.value)?.taskRevision, taskForm, adoptPersonal.value])
const deleteConfirmation = useActionConfirm(deleteContext)
const editorDirty = computed(() => editorOpen.value && (editorUnconfirmed.value || editorSnapshot.value !== JSON.stringify(taskForm) || adoptPersonal.value))
function editTask(task) { if (working.value) return; editorOperation.value = crypto.randomUUID(); deleteOperation.value = crypto.randomUUID(); editorUnconfirmed.value = false; editorRevision.value = task?.taskRevision ?? null; adoptPersonal.value = false; editingId.value = task?.id || null; Object.assign(taskForm, { title: task?.title || '', minutes: task?.minutes ?? '', date: task?.date || '', startTime: task?.startTime || '', deadline: task?.deadline || '', priority: task?.priority || 2 }); editorSnapshot.value = JSON.stringify(taskForm); editorOpen.value = true }
async function discardPrompt(message) { try { await confirmUnsaved(ElMessageBox.confirm, message, '保留这次修改？', { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }); return true } catch { return false } }
async function closeEditor(done) { deleteConfirmation.cancel(); if (working.value || (editorDirty.value && !await discardPrompt('任务还没有保存，离开会放弃这次修改。'))) return; editorOpen.value = false; if (typeof done === 'function') done() }
function taskPayload(releaseSchedule = false) {
  const baseline = JSON.parse(editorSnapshot.value)
  const changedFields = Object.keys(taskForm).filter(name => String(taskForm[name] ?? '') !== String(baseline[name] ?? ''))
  return { id: editingId.value, ...taskForm, expectedTaskRevision: editorRevision.value, changedFields, adopt: adoptPersonal.value, releaseSchedule, operationId: editorOperation.value, minutes: taskForm.minutes === '' ? null : Number(taskForm.minutes) }
}
async function releaseSchedule() { const ok = await perform(() => learningApi.saveTask(taskPayload(true))); editorUnconfirmed.value = !ok; if (ok) { editorOpen.value = false; ElMessage.success('已保存其他修改，并交回自动安排') } }
async function saveTask() { const ok = await perform(() => learningApi.saveTask(taskPayload())); editorUnconfirmed.value = !ok; if (ok) { editorOpen.value = false; ElMessage.success('学习任务已保存') } }
async function deleteTask() {
  if (working.value || deletePending.value || !editingId.value) return
  const target = Object.freeze({ id: editingId.value, expectedTaskRevision: editorRevision.value, operationId: deleteOperation.value }), context = deleteContext(), editorId = editorOperation.value
  deletePending.value = true
  try {
    const permit = await deleteConfirmation.request('删除这条学习清单？已经加入待办的副本会保留。', '删除任务', { confirmButtonText: '删除', cancelButtonText: '保留' }, () => deleteContext() === context)
    if (!permit?.consume()) return
    const ok = await perform(() => learningApi.deleteTask(target))
    if (editorOperation.value === editorId && editingId.value === target.id) { editorUnconfirmed.value = !ok; if (ok) editorOpen.value = false }
  } finally { deletePending.value = false }
}
function hasDraft() { return preferencesDirty.value || supplementDirty.value || editorDirty.value || feedbackDialog.value?.hasUnsaved() }
function handleUnload(event) { if (hasDraft() || feedbackDialog.value?.isSubmitting() || (busy.value && editorOpen.value)) { event.preventDefault(); event.returnValue = '' } }
onBeforeRouteLeave(async () => { if (feedbackDialog.value?.isSubmitting() || (busy.value && editorOpen.value)) return false; if (!hasDraft()) return true; const discard = await discardPrompt('还有未保存或未确认的偏好、任务或执行记录。已经成功保存的请求不会撤回。'); if (discard) feedbackDialog.value?.discard(); return discard })
onMounted(() => { load(); window.addEventListener('beforeunload', handleUnload); timer = setInterval(async () => { if (state.value.active || busy.value) { try { const value = await learningApi.getState(); if (alive) apply(value) } catch {} } }, 1500) })
onBeforeUnmount(() => { alive = false; clearInterval(timer); window.removeEventListener('beforeunload', handleUnload) })
</script>
<style scoped src="@/assets/learning.css"></style>
