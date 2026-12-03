<template>
  <div class="page-container todo-page">
    <header class="page-header"><div><p class="eyebrow">留一点专注给重要的事</p><h1 class="page-title">待办清单</h1><p class="page-subtitle">一次一件事，慢慢完成。</p></div><button class="primary-button" type="button" @click="openCreate"><el-icon><Plus /></el-icon>新建待办</button></header>

    <div class="list-toolbar"><div class="segmented-control" role="group" aria-label="筛选待办"><button v-for="item in filters" :key="item.value" type="button" :class="{ active: filter === item.value }" :aria-pressed="filter === item.value" @click="changeFilter(item.value)">{{ item.label }}</button></div><span v-if="!loading && !error" class="record-count">{{ total }} 项{{ filter === 'completed' ? '已完成' : filter === 'pending' ? '待完成' : '待办' }}</span><span v-else-if="loading" class="record-count" role="status">正在读取…</span></div>

    <div v-if="error" class="error-banner" role="alert"><span>{{ error }}</span><button type="button" @click="load">重新加载</button></div>
    <section class="panel todo-panel" :aria-busy="loading" aria-label="待办列表">
      <div v-if="loading" class="list-loading" aria-hidden="true"><div v-for="line in 4" :key="line" class="skeleton-row"><i /><div><span /><span /></div></div></div>
      <div v-else-if="error" class="empty-state"><el-icon><Connection /></el-icon><h2>暂时无法读取待办</h2><p>你的清单仍会保留，稍后可以重新加载。</p></div>
      <div v-else-if="todos.length === 0" class="empty-state"><el-icon><CircleCheck /></el-icon><h2>{{ emptyTitle }}</h2><p>{{ emptyDescription }}</p><button v-if="filter !== 'completed'" class="secondary-button" type="button" @click="openCreate">添加一件小事</button></div>
      <ul v-else class="todo-list">
        <li v-for="todo in todos" :key="todo.id" class="todo-item" :class="{ 'is-complete': todo.status === 1 }">
          <button class="completion-button" type="button" :class="{ checked: todo.status === 1, pending: pendingIds.has(todo.id) }" :aria-label="`${todo.status === 1 ? '标为未完成' : '完成'}：${todo.content}`" :aria-pressed="todo.status === 1" :disabled="pendingIds.has(todo.id)" @click="toggle(todo)"><el-icon v-if="todo.status === 1"><Check /></el-icon></button>
          <div class="todo-copy"><p class="todo-content">{{ todo.content }}</p><div class="todo-meta"><span v-if="effectiveDue(todo)" :class="{ overdue: isOverdue(todo) }"><el-icon><Calendar /></el-icon>{{ dueLabel(effectiveDue(todo)) }}{{ isOverdue(todo) ? ' · 已逾期' : '' }}</span><span v-if="todo.plannedDate">计划 {{ dueLabel(todo.plannedDate) }}</span><span v-if="todo.dueDate && !effectiveDue(todo)">原日期 {{ dueLabel(todo.dueDate) }} · 待核验</span><span v-if="todo.priority === 1" class="priority-high">优先处理</span><span v-else-if="todo.priority === 3">低优先级</span><span v-if="!todo.dueDate && todo.priority !== 1 && todo.priority !== 3">无截止日期</span></div></div>
          <div class="row-actions"><button class="icon-button" type="button" :aria-label="`编辑：${todo.content}`" title="编辑待办" :disabled="pendingIds.has(todo.id)" @click="openEdit(todo)"><el-icon><EditPen /></el-icon></button><button class="icon-button delete-button" type="button" :aria-label="`删除：${todo.content}`" title="删除待办" :disabled="pendingIds.has(todo.id)" @click="remove(todo)"><el-icon><Delete /></el-icon></button></div>
        </li>
      </ul>
      <button v-if="!loading && !error && todos.length" class="inline-add" type="button" @click="openCreate"><el-icon><Plus /></el-icon>添加待办</button>
    </section>
    <div v-if="total > pageSize && !error" class="pagination-row"><span>每页 {{ pageSize }} 项</span><el-pagination v-model:current-page="page" :page-size="pageSize" :total="total" layout="prev, pager, next" :disabled="loading" @current-change="load" /></div>

    <el-dialog v-model="dialogVisible" :title="editingId !== null ? '编辑待办' : '新建待办'" width="min(460px, calc(100vw - 40px))" :close-on-click-modal="!saving" :close-on-press-escape="!saving" :show-close="!saving" :before-close="closeDialog" @closed="clearFormValidation">
      <p class="dialog-intro">把想做的事写下来，给它一个开始。</p>
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top" :disabled="saving" @submit.prevent="submit">
        <el-form-item label="待办内容" prop="content"><el-input v-model="form.content" type="textarea" :rows="3" maxlength="500" show-word-limit placeholder="接下来，想完成什么？" autofocus /></el-form-item>
        <el-form-item label="计划日期（可选，不是截止）"><el-date-picker v-model="form.plannedDate" type="date" value-format="YYYY-MM-DD" placeholder="不设置计划日期" clearable class="due-date-input" /></el-form-item><el-form-item label="截止日期（可选）"><el-date-picker v-model="form.dueDate" type="date" value-format="YYYY-MM-DD" format="YYYY 年 MM 月 DD 日" placeholder="不设置截止日期" clearable class="due-date-input" /></el-form-item>
        <el-checkbox v-if="unverifiedDeadline" v-model="form.confirmDeadline">将该日期确认为我设定的截止日期</el-checkbox>
        <el-form-item label="优先级"><el-radio-group v-model="form.priority"><el-radio :label="3">低</el-radio><el-radio :label="2">普通</el-radio><el-radio :label="1">高</el-radio></el-radio-group></el-form-item>
        <p v-if="submitError" class="form-error" role="alert">{{ submitError }}</p>
      </el-form>
      <template #footer><button class="secondary-button" type="button" :disabled="saving" @click="closeDialog()">取消</button><button class="primary-button" type="button" :disabled="saving" @click="submit">{{ saving ? '正在保存…' : '保存待办' }}</button></template>
    </el-dialog>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import dayjs from 'dayjs'
import { businessDate } from '@/utils/business-date'
import { ElMessage, ElMessageBox } from 'element-plus'
import { confirmUnsaved } from '@/utils/unsaved-confirm.mjs'
import { useActionConfirm } from '@/composables/useActionConfirm'
import { todoApi } from '@/api/todo'
import { isLocalMode } from '@/config/storage'

const todos = ref([])
const today = ref(businessDate())
let dateTimer
function refreshDate() { today.value = businessDate() }
const filter = ref('all')
const filters = [{ value: 'all', label: '全部' }, { value: 'pending', label: '未完成' }, { value: 'completed', label: '已完成' }]
const page = ref(1)
const pageSize = 12
const total = ref(0)
const loading = ref(false)
const error = ref('')
const pendingIds = reactive(new Set())
const dialogVisible = ref(false)
const editingId = ref(null)
const editingRevision = ref(null), creationId = ref(null)
const formBaseline = ref(''), unconfirmed = ref(false)
const saving = ref(false)
const submitError = ref('')
const formRef = ref(null)
const unverifiedDeadline = ref(false)
const form = reactive({ content: '', dueDate: null, plannedDate: null, priority: 2, confirmDeadline: false })
const formDirty = computed(() => dialogVisible.value && (unconfirmed.value || formBaseline.value !== JSON.stringify(form)))
const rules = { content: [{ required: true, whitespace: true, message: '写下一件你想完成的事', trigger: 'blur' }, { max: 500, message: '待办内容不能超过 500 字', trigger: 'blur' }] }
const deleteConfirmation = useActionConfirm(() => JSON.stringify(todos.value))
const emptyTitle = computed(() => filter.value === 'completed' ? '完成的事，会留在这里' : filter.value === 'pending' ? '没有待完成的事' : '从一件小事开始')
const emptyDescription = computed(() => filter.value === 'completed' ? '勾选待办左侧的圆圈，就能记下一次完成。' : '读几页书，练习一段代码，或留一点时间给自己。')
let requestId = 0

async function load() {
  const id = ++requestId
  loading.value = true
  error.value = ''
  try {
    const status = filter.value === 'all' ? undefined : filter.value === 'pending' ? 0 : 1
    const data = await todoApi.getList(status, page.value, pageSize)
    if (id !== requestId) return
    total.value = Number(data.total || 0)
    const lastPage = Math.max(1, Math.ceil(total.value / pageSize))
    if (page.value > lastPage) {
      page.value = lastPage
      await load()
      return
    }
    todos.value = data.records || []
  } catch {
    if (id === requestId) error.value = '暂时无法读取待办，请重试；详细原因见上方提示。'
  } finally {
    if (id === requestId) loading.value = false
  }
}
function changeFilter(value) {
  if (filter.value === value) return
  filter.value = value
  page.value = 1
  load()
}
function clearFormValidation() { formRef.value?.clearValidate() }
function openCreate() {
  if (saving.value) return
  editingId.value = null
  editingRevision.value = null; creationId.value = isLocalMode ? crypto.randomUUID() : null
  unverifiedDeadline.value = false
  Object.assign(form, { content: '', dueDate: null, plannedDate: null, priority: 2, confirmDeadline: false })
  formBaseline.value = JSON.stringify(form); unconfirmed.value = false
  submitError.value = ''
  dialogVisible.value = true
  nextTick(clearFormValidation)
}
function openEdit(todo) {
  if (saving.value) return
  editingId.value = todo.id
  editingRevision.value = todo.todoRevision
  unverifiedDeadline.value = Boolean(todo.dueDate && !effectiveDue(todo))
  Object.assign(form, { content: todo.content, dueDate: todo.dueDate || null, plannedDate: todo.plannedDate || null, priority: todo.priority || 2, confirmDeadline: false })
  formBaseline.value = JSON.stringify(form); unconfirmed.value = false
  submitError.value = ''
  dialogVisible.value = true
  nextTick(clearFormValidation)
}
async function submit() {
  if (saving.value) return
  saving.value = true
  submitError.value = ''
  try {
    const valid = await formRef.value.validate().catch(() => false)
    if (!valid) return
    const payload = { content: form.content.trim(), dueDate: form.dueDate || null, plannedDate: form.plannedDate || null, priority: form.priority, confirmDeadline: form.confirmDeadline }
    if (editingId.value !== null) await todoApi.update(editingId.value, payload, editingRevision.value)
    else await todoApi.create(payload, creationId.value)
    dialogVisible.value = false
    ElMessage.success(editingId.value !== null ? '待办已更新' : '待办已添加')
    await load()
  } catch (failure) {
    unconfirmed.value = true
    submitError.value = failure.code === 'TODO_OPERATION_CONFLICT' ? '原请求可能已保存。请先刷新待办确认结果，当前草稿已保留，不会重复创建。' : failure.message || '结果尚未确认，内容已保留。请重试原请求；若修改过失败的创建草稿，请先刷新确认已保存结果。'
  } finally {
    saving.value = false
  }
}
async function confirmDiscard() { if (saving.value) return false; if (!formDirty.value) return true; try { await confirmUnsaved(ElMessageBox.confirm, '待办仍有未保存或未确认的修改，离开不会撤回已经成功保存的请求。', '保留这次修改？', { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }); return true } catch { return false } }
async function closeDialog(done) { if (!await confirmDiscard()) return; dialogVisible.value = false; unconfirmed.value = false; if (typeof done === 'function') done() }
function protectUnload(event) { if (saving.value || formDirty.value) { event.preventDefault(); event.returnValue = '' } }
onBeforeRouteLeave(confirmDiscard)
async function toggle(todo) {
  if (pendingIds.has(todo.id)) return
  pendingIds.add(todo.id)
  try { await todoApi.toggleComplete(todo); await load() }
  catch { /* Shared request handler displays the error; retain the current state. */ }
  finally { pendingIds.delete(todo.id) }
}
async function remove(todo) {
  if (pendingIds.has(todo.id)) return
  const target = Object.freeze({ ...todo }), snapshot = JSON.stringify(todo)
  pendingIds.add(target.id)
  try {
    const permit = await deleteConfirmation.request(`“${target.content.length > 70 ? `${target.content.slice(0, 70)}…` : target.content}”将被删除。`, '删除这条待办？', { confirmButtonText: '删除', cancelButtonText: '保留', type: 'warning' }, () => todos.value.some(row => row.id === target.id && JSON.stringify(row) === snapshot))
    if (!permit?.consume()) return
    await todoApi.delete(target)
    ElMessage.success('待办已删除')
    await load()
  } catch { /* Cancel/close is intentional; the request handler displays API failures. */ }
  finally { pendingIds.delete(target.id) }
}
function effectiveDue(todo) { return Object.hasOwn(todo, 'effectiveDeadline') ? todo.effectiveDeadline : todo.dueDate }
function isOverdue(todo) { return todo.status !== 1 && effectiveDue(todo) && dayjs(effectiveDue(todo)).isBefore(dayjs(today.value), 'day') }
function dueLabel(value) {
  const date = dayjs(value)
  if (date.isSame(dayjs(today.value), 'day')) return '今天'
  if (date.isSame(dayjs(today.value).add(1, 'day'), 'day')) return '明天'
  return date.format(date.year() === dayjs(today.value).year() ? 'M 月 D 日' : 'YYYY 年 M 月 D 日')
}
onMounted(() => { load(); dateTimer = setInterval(refreshDate, 30000); window.addEventListener('focus', refreshDate); window.addEventListener('beforeunload', protectUnload) })
onBeforeUnmount(() => { requestId += 1; clearInterval(dateTimer); window.removeEventListener('focus', refreshDate); window.removeEventListener('beforeunload', protectUnload) })
</script>

<style scoped>
.todo-page { max-width: 1040px; margin: 0 auto; }
.list-toolbar { display: flex; align-items: center; justify-content: space-between; gap: 16px; margin-bottom: 22px; }
.segmented-control { display: inline-flex; align-items: center; padding: 3px; background: #eeede8; border-radius: 8px; }
.segmented-control button { min-width: 68px; min-height: 29px; padding: 5px 14px; border: 0; border-radius: 6px; background: transparent; color: var(--muted); font: inherit; font-size: 12px; cursor: pointer; transition: background .15s, color .15s; }
.segmented-control button.active { background: white; color: var(--text); box-shadow: 0 1px 3px #25251b0c; }
.segmented-control button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.record-count { font-size: 12px; color: var(--muted); }
.todo-panel { padding: 0 26px; overflow: hidden; }
.todo-list { list-style: none; padding: 0; margin: 0; }
.todo-item { display: flex; align-items: flex-start; gap: 14px; padding: 22px 0; border-bottom: 1px solid var(--line); }
.completion-button { display: grid; place-items: center; width: 20px; height: 20px; flex: 0 0 20px; padding: 0; margin-top: 2px; border: 1.5px solid #c7c7bd; background: transparent; border-radius: 50%; cursor: pointer; color: white; transition: border-color .15s, background .15s; }
.completion-button:hover { border-color: var(--accent); background: var(--accent-soft); }
.completion-button.checked { background: var(--green); border-color: var(--green); }
.completion-button:focus-visible { outline: 2px solid var(--accent); outline-offset: 4px; }
.completion-button.pending { opacity: .5; cursor: wait; }
.completion-button .el-icon { font-size: 12px; }
.todo-copy { flex: 1; min-width: 0; }
.todo-content { color: var(--text); font-size: 14px; line-height: 1.65; overflow-wrap: anywhere; white-space: pre-wrap; }
.is-complete .todo-content { color: var(--muted); text-decoration: line-through; }
.todo-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 14px; margin-top: 5px; min-height: 17px; color: var(--muted); font-size: 11px; line-height: 1.5; }
.todo-meta span { display: inline-flex; gap: 4px; align-items: center; }
.todo-meta .overdue { color: #a6654e; }
.todo-meta .priority-high { color: var(--accent); }
.row-actions { display: flex; gap: 2px; flex-shrink: 0; opacity: .65; transition: opacity .15s; }
.todo-item:hover .row-actions, .todo-item:focus-within .row-actions { opacity: 1; }
.row-actions .icon-button { width: 30px; height: 30px; color: var(--muted); }
.delete-button:hover { color: #a65345; background: #f7eeea; }
.inline-add { display: flex; align-items: center; gap: 13px; width: 100%; padding: 19px 0; border: 0; background: transparent; color: var(--muted); font: inherit; font-size: 13px; cursor: pointer; text-align: left; }
.inline-add:hover { color: var(--accent); }
.inline-add .el-icon { width: 21px; font-size: 17px; }
.inline-add:focus-visible { outline: 2px solid var(--accent); outline-offset: -3px; }
.pagination-row { display: flex; justify-content: space-between; align-items: center; margin-top: 20px; color: var(--muted); font-size: 11px; }
.dialog-intro { color: var(--muted); font-size: 12px; margin: 0 0 22px; }
.due-date-input { width: 100% !important; }
.form-error { color: #a65345; font-size: 12px; line-height: 1.6; margin-bottom: 10px; }
:deep(.el-dialog__footer) { display: flex; justify-content: flex-end; gap: 8px; }
.list-loading { padding: 3px 0; }
.skeleton-row { display: flex; align-items: center; gap: 15px; padding: 24px 0; border-bottom: 1px solid var(--line); }
.skeleton-row:last-child { border-bottom: 0; }
.skeleton-row > i { width: 20px; height: 20px; border: 1px solid var(--line); border-radius: 50%; }
.skeleton-row > div { display: grid; gap: 10px; width: 65%; }
.skeleton-row span { display: block; height: 10px; border-radius: 4px; background: var(--sidebar); }
.skeleton-row span + span { width: 35%; height: 7px; }
@media (max-width: 850px) { .todo-panel { padding: 0 20px; } .todo-item { gap: 10px; } .row-actions { opacity: .7; } }
@media (prefers-reduced-motion: reduce) { .segmented-control button, .completion-button, .row-actions { transition: none; } }
</style>
