<template>
  <div class="page-container diary-page">
    <header class="editor-header">
      <router-link to="/diary-list" class="back-link"><el-icon><ArrowLeft /></el-icon> 全部日记</router-link>
      <div class="editor-actions"><span class="save-status" :class="{ dirty: dirty || saveError, saved: ready && hasSaved && !dirty && !saving && !saveError }" aria-live="polite"><i />{{ statusText }}</span><button class="primary-button" :disabled="saving || loading || !ready" @click="save"><el-icon><Check /></el-icon>{{ saving ? '保存中…' : '保存' }}</button></div>
    </header>
    <div v-if="loadError" class="error-banner" role="alert"><span>{{ loadError }}</span><button class="secondary-button" @click="load(date)">重试</button></div>
    <div v-if="saveError" class="error-banner" role="alert"><span>保存未成功，你的内容仍保留在当前页面，请稍后重试。</span></div>
    <section class="writing-paper" :aria-busy="loading">
      <div class="paper-heading">
        <div class="date-row"><el-date-picker v-model="pickerDate" type="date" value-format="YYYY-MM-DD" format="YYYY 年 MM 月 DD 日" :clearable="false" :editable="false" :disabled="saving" aria-label="日记日期" class="diary-date-picker" @change="changeDate" /><span class="weekday">{{ weekday }}</span></div>
        <input v-model="form.title" class="title-input" placeholder="给今天起个名字" maxlength="200" aria-label="日记标题" :disabled="!ready || saving" />
        <p class="writing-hint">把今天的想法，慢慢写下来。</p>
      </div>
      <div v-if="loading" class="editor-loading" role="status"><span class="loading-line" /><span class="loading-line short" /><p>正在翻开这一页…</p></div>
      <template v-else-if="ready">
        <MdEditor v-model="form.content" :preview="false" :toolbars="toolbars" :footers="[]" :read-only="saving" :custom-icon="editorIcons" no-iconfont no-prettier no-upload-img :no-highlight="isLocalMode" :no-mermaid="isLocalMode" :no-katex="isLocalMode" :no-echarts="isLocalMode" language="zh-CN" preview-theme="github" placeholder="从一个念头、一件小事开始…" class="markdown-editor" @on-save="save" />
        <div class="reflection-section"><label for="diary-summary"><el-icon><Sunny /></el-icon> 今日复盘 <span>可选</span></label><textarea id="diary-summary" v-model="form.summary" rows="3" maxlength="10000" :disabled="saving" placeholder="今天有哪些收获？有什么想留给明天的自己？" /></div>
      </template>
      <div v-else class="empty-state"><el-icon><Document /></el-icon><h2>这一页暂时未能打开</h2><p>请重试读取日记，加载成功后即可编辑。</p></div>
      <footer class="paper-footer"><span>{{ wordCount }} 字</span><span>手动保存 <kbd>Ctrl / ⌘ S</kbd></span></footer>
    </section>
  </div>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import { onBeforeRouteLeave, onBeforeRouteUpdate, useRoute, useRouter } from 'vue-router'
import { ElMessage, ElMessageBox } from 'element-plus'
import { confirmUnsaved } from '@/utils/unsaved-confirm.mjs'
import { MdEditor, config } from 'md-editor-v3'
import dayjs from 'dayjs'
import 'md-editor-v3/lib/style.css'
import { diaryApi } from '@/api/diary'
import { editorIcons } from '@/assets/editor-icons'
import { isLocalMode } from '@/config/storage'

// Use Chromium's built-in fullscreen support instead of loading a CDN script.
const fullscreenListeners = []
if (isLocalMode) config({ editorExtensions: { screenfull: { instance: {
  get isEnabled() { return document.fullscreenEnabled },
  get isFullscreen() { return Boolean(document.fullscreenElement) },
  request: () => document.documentElement.requestFullscreen().catch(() => ElMessage.info('暂时无法进入全屏')),
  exit: () => document.exitFullscreen().catch(() => {}),
  on: (event, handler) => {
    const name = event === 'change' ? 'fullscreenchange' : 'fullscreenerror'
    document.addEventListener(name, handler)
    fullscreenListeners.push([name, handler])
  }
} } } })
onBeforeUnmount(() => fullscreenListeners.forEach(([event, handler]) => document.removeEventListener(event, handler)))

const route = useRoute()
const router = useRouter()
const date = ref(String(route.params.date || ''))
const pickerDate = ref(date.value)
const saving = ref(false)
const loading = ref(true)
const ready = ref(false)
const loadError = ref('')
const saveError = ref(false)
const savedSnapshot = ref('')
const hasSaved = ref(false)
const form = reactive({ title: '', content: '', summary: '' })
const toolbars = ['bold', 'italic', 'title', '-', 'unorderedList', 'orderedList', 'quote', 'code', 'link', '-', 'revoke', 'next', '=', 'preview']
let requestId = 0
const snapshot = () => JSON.stringify({ title: form.title, content: form.content, summary: form.summary })
const dirty = computed(() => ready.value && snapshot() !== savedSnapshot.value)
const wordCount = computed(() => form.content.replace(/\s/g, '').length)
const weekday = computed(() => dayjs(date.value).isValid() ? ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][dayjs(date.value).day()] : '')
const statusText = computed(() => loading.value ? '正在读取' : !ready.value ? '尚未读取' : saving.value ? '保存中' : saveError.value ? '保存失败' : dirty.value ? '有未保存的修改' : hasSaved.value ? '已保存' : '新的一页')

async function load(value) {
  const currentRequest = ++requestId
  date.value = String(value || '')
  pickerDate.value = date.value
  ready.value = false
  loading.value = true
  loadError.value = ''
  saveError.value = false
  hasSaved.value = false
  Object.assign(form, { title: '', content: '', summary: '' })
  try {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date.value) || !dayjs(date.value).isValid() || dayjs(date.value).format('YYYY-MM-DD') !== date.value) {
      loadError.value = '日期格式不正确，请选择一个有效日期。'
      return
    }
    const diary = await diaryApi.getByDate(date.value)
    if (currentRequest !== requestId) return
    Object.assign(form, { title: String(diary?.title ?? ''), content: String(diary?.content ?? ''), summary: String(diary?.summary ?? '') })
    savedSnapshot.value = snapshot()
    hasSaved.value = Boolean(diary)
    ready.value = true
  } catch {
    if (currentRequest === requestId) loadError.value = '日记未能加载，请重试；详细原因见上方提示。'
  } finally {
    if (currentRequest === requestId) loading.value = false
  }
}

async function save() {
  if (!ready.value || loading.value || saving.value) return
  const saveDate = date.value
  const savedForm = { title: form.title, content: form.content, summary: form.summary }
  saving.value = true
  saveError.value = false
  try {
    await diaryApi.saveOrUpdate({ diaryDate: saveDate, ...savedForm, title: savedForm.title.trim() || saveDate })
    savedSnapshot.value = JSON.stringify(savedForm)
    hasSaved.value = true
    ElMessage.success('日记已保存')
  } catch {
    saveError.value = true
  } finally {
    saving.value = false
  }
}

async function confirmLeave() {
  if (saving.value) { ElMessage.info('正在保存，请稍候再切换页面'); return false }
  if (!dirty.value) return true
  try {
    await confirmUnsaved(ElMessageBox.confirm, '这一页还有未保存的内容，离开后这些修改不会保留。', '离开这一页？', { confirmButtonText: '放弃修改并离开', cancelButtonText: '继续编辑', type: 'warning', closeOnClickModal: false })
    return true
  } catch { return false }
}
async function changeDate(value) {
  if (!value || value === date.value) { pickerDate.value = date.value; return }
  try { await router.push(`/diary/${value}`) } finally { pickerDate.value = date.value }
}
function handleShortcut(event) {
  if (event.isComposing || event.keyCode === 229) return
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
    event.preventDefault()
    event.stopPropagation()
    save()
  }
}
function handleUnload(event) {
  if (dirty.value || saving.value) { event.preventDefault(); event.returnValue = '' }
}
onBeforeRouteLeave(confirmLeave)
onBeforeRouteUpdate((to, from) => to.params.date !== from.params.date ? confirmLeave() : true)
watch(() => route.params.date, load, { immediate: true })
onMounted(() => { window.addEventListener('keydown', handleShortcut, true); window.addEventListener('beforeunload', handleUnload) })
onBeforeUnmount(() => { requestId += 1; window.removeEventListener('keydown', handleShortcut, true); window.removeEventListener('beforeunload', handleUnload) })
</script>

<style scoped>
.diary-page { max-width: 1440px; margin: 0 auto; }
.editor-header { display: flex; align-items: center; justify-content: space-between; margin-bottom: 25px; gap: 16px; }
.back-link { display: inline-flex; align-items: center; gap: 7px; color: var(--muted); text-decoration: none; font-size: 13px; }
.back-link:hover { color: var(--accent); }
.editor-actions { display: flex; align-items: center; gap: 22px; }
.save-status { font-size: 11px; display: inline-flex; align-items: center; gap: 6px; color: var(--muted); }
.save-status i { width: 5px; height: 5px; border-radius: 50%; background: currentColor; }
.save-status.dirty { color: var(--accent); }
.save-status.saved { color: var(--green); }
.writing-paper { border: 1px solid var(--line); border-radius: 15px; background: var(--surface); box-shadow: 0 4px 18px #4b3d2510; overflow: hidden; }
.paper-heading { padding: 30px 42px 20px; }
.date-row { display: flex; align-items: center; gap: 14px; margin-bottom: 24px; }
.diary-date-picker { width: 190px !important; }
.date-row :deep(.el-input__wrapper) { padding: 0; box-shadow: none !important; background: transparent; }
.date-row :deep(.el-input__inner) { color: var(--muted); font-size: 12px; }
.date-row :deep(.el-input__prefix) { color: var(--accent); }
.date-row :deep(.el-input.is-disabled .el-input__wrapper) { background: transparent; }
.weekday { font-size: 11px; color: var(--muted); padding-left: 14px; border-left: 1px solid var(--line); }
.title-input { border: none; outline: none; font: inherit; font-size: 29px; font-weight: 600; letter-spacing: -.7px; line-height: 1.5; width: 100%; padding: 0; color: var(--text); background: transparent; }
.title-input::placeholder { color: #c0bdb4; }
.title-input:focus-visible { outline: none; box-shadow: 0 2px var(--accent-soft); }
.writing-hint { font-size: 12px; color: #a09d94; margin: 8px 0 0; }
.markdown-editor { height: 420px; border: none; --md-color: var(--text); --md-bk-color: var(--surface); --md-border-color: var(--line); --md-hover-color: var(--accent); --md-bk-color-outstand: var(--bg); }
.markdown-editor :deep(.md-editor-toolbar-wrapper) { border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); padding: 6px 27px; background: #fcfbf8; }
.markdown-editor :deep(.md-editor-toolbar-item) { color: #7b7c74; }
.markdown-editor :deep(.cm-scroller) { font-family: inherit; font-size: 14px; line-height: 1.95; }
.markdown-editor :deep(.cm-content) { padding: 24px 38px; caret-color: var(--accent); }
.markdown-editor :deep(.cm-placeholder) { color: #b0ada5; }
.markdown-editor :deep(.md-editor-preview-wrapper) { padding: 24px 30px; }
.reflection-section { margin: 0 42px; padding: 22px 0 24px; border-top: 1px solid var(--line); }
.reflection-section label { display: flex; align-items: center; gap: 8px; color: var(--text); font-size: 12px; font-weight: 600; }
.reflection-section label > .el-icon { color: var(--accent); font-size: 15px; }
.reflection-section label span { font-size: 10px; font-weight: 400; color: var(--muted); margin-left: 1px; }
.reflection-section textarea { width: 100%; padding: 13px 0 0; background: transparent; border: 0; resize: vertical; min-height: 80px; outline: none; color: var(--text); font: inherit; font-size: 13px; line-height: 1.9; }
.reflection-section textarea::placeholder { color: #aaa79f; }
.reflection-section textarea:focus-visible { box-shadow: 0 2px var(--accent-soft); }
.paper-footer { display: flex; align-items: center; justify-content: space-between; border-top: 1px solid var(--line); padding: 14px 30px; color: var(--muted); font-size: 10px; }
kbd { font: inherit; margin-left: 9px; padding: 2px 5px; border: 1px solid var(--line); border-radius: 4px; }
.editor-loading { padding: 40px 42px; min-height: 400px; }
.editor-loading p { color: var(--muted); font-size: 12px; margin-top: 28px; }
.loading-line { display: block; width: 70%; height: 12px; margin-bottom: 19px; background: var(--sidebar); border-radius: 4px; }
.loading-line.short { width: 45%; }
@media (max-width: 820px) { .paper-heading { padding: 25px 25px 18px; } .reflection-section { margin: 0 25px; } .markdown-editor :deep(.cm-content) { padding: 20px 22px; } .markdown-editor :deep(.md-editor-toolbar-wrapper) { padding: 5px 13px; } .editor-actions { gap: 12px; } .title-input { font-size: 26px; } }
@media (max-width: 600px) { .save-status { display: none; } .weekday { padding-left: 8px; } .date-row { gap: 8px; } }
</style>
