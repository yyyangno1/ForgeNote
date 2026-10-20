<template>
  <div class="page-container journal-page">
    <header class="page-header">
      <div>
        <p class="eyebrow">留住每一点成长</p>
        <h1 class="page-title">我的日记<span v-if="!loading && !loadError" class="total-count">{{ total }}</span></h1>
        <p class="page-subtitle">想法、收获，还有值得记下的小事。</p>
      </div>
      <router-link :to="`/diary/${today}`" class="primary-button"><el-icon><EditPen /></el-icon> 写日记</router-link>
    </header>
    <div v-if="loadError" class="error-banner" role="alert"><span>日记暂时未能加载，请重试；详细原因见上方提示。</span><button class="secondary-button" @click="load">重试</button></div>
    <section class="journal-paper" :aria-busy="loading" aria-label="日记列表">
      <div class="list-caption"><span>全部记录</span><span>{{ loading ? '正在读取…' : '按日期倒序' }}</span></div>
      <div v-if="loading" class="list-loading" role="status">
        <div v-for="n in 4" :key="n" class="skeleton-row"><i /><div><i /><i /></div></div>
        <span class="visually-hidden">正在加载日记</span>
      </div>
      <div v-else-if="loadError" class="empty-state"><el-icon><Document /></el-icon><h2>暂时无法显示记录</h2><p>暂时无法打开日记，请稍后重新加载。</p></div>
      <div v-else-if="records.length === 0" class="empty-state journal-empty">
        <div class="empty-note"><el-icon><Notebook /></el-icon></div>
        <h2>从今天的一小段开始</h2>
        <p>不必写得完整，把刚刚想到的记下来就好。</p>
        <router-link :to="`/diary/${today}`" class="secondary-button">写下第一篇日记 <el-icon><ArrowRight /></el-icon></router-link>
      </div>
      <div v-else class="journal-list">
        <router-link v-for="item in records" :key="item.id || item.diaryDate" :to="`/diary/${item.diaryDate}`" class="journal-entry">
          <div class="entry-date"><strong>{{ datePart(item.diaryDate, 'DD') }}</strong><span>{{ datePart(item.diaryDate, 'YYYY / MM') }}</span></div>
          <div class="entry-body"><h2>{{ item.title || '未命名日记' }}</h2><p>{{ preview(item.content) || preview(item.summary) || '这篇日记还没有正文。' }}</p><span class="entry-meta"><span v-if="item.diaryDate === today" class="today-dot" />{{ item.diaryDate === today ? '今天' : weekday(item.diaryDate) }}<span class="meta-dot">·</span>{{ textLength(item.content) }} 字</span></div>
          <el-icon class="entry-arrow"><ArrowRight /></el-icon>
        </router-link>
      </div>
      <div v-if="!loading && !loadError && total > pageSize" class="pager"><span>第 {{ page }} 页</span><el-pagination v-model:current-page="page" :page-size="pageSize" layout="prev, pager, next" :total="total" @current-change="load" /></div>
    </section>
    <p class="journal-footnote">每一页，都是与自己的对话。</p>
  </div>
</template>

<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import dayjs from 'dayjs'
import { businessDate } from '@/utils/business-date'
import { diaryApi } from '@/api/diary'
const records = ref([])
const total = ref(0)
const page = ref(1)
const loading = ref(true)
const loadError = ref(false)
const pageSize = 10
const today = ref(businessDate())
let dateTimer
const refreshDate = () => { today.value = businessDate() }
let requestId = 0
const cleanText = (content) => String(content ?? '').replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, '').replace(/[#*_`>~]/g, '').replace(/\s+/g, ' ').trim()
const preview = (content) => cleanText(content).slice(0, 150)
const textLength = (content) => cleanText(content).replace(/\s/g, '').length
const datePart = (value, format) => value && dayjs(value).isValid() ? dayjs(value).format(format) : '—'
const weekday = (value) => value && dayjs(value).isValid() ? ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][dayjs(value).day()] : ''
async function load() {
  const currentRequest = ++requestId
  loading.value = true
  loadError.value = false
  try {
    const data = await diaryApi.getList(page.value, pageSize)
    if (currentRequest !== requestId) return
    records.value = Array.isArray(data?.records) ? data.records.filter(Boolean) : []
    total.value = Number(data?.total || 0)
  } catch {
    if (currentRequest === requestId) loadError.value = true
  } finally {
    if (currentRequest === requestId) loading.value = false
  }
}
onMounted(() => { load(); dateTimer = setInterval(refreshDate, 30000); window.addEventListener('focus', refreshDate) })
onBeforeUnmount(() => { requestId += 1; clearInterval(dateTimer); window.removeEventListener('focus', refreshDate) })
</script>

<style scoped>
.journal-page { max-width: 1440px; margin: 0 auto; }
.page-title { display: flex; align-items: center; gap: 13px; }
.total-count { font-size: 13px; font-weight: 500; color: var(--muted); background: var(--sidebar); border: 1px solid var(--line); border-radius: 9px; padding: 3px 9px; }
.journal-paper { border: 1px solid var(--line); border-radius: 16px; background: var(--surface); overflow: hidden; }
.list-caption { display: flex; align-items: center; justify-content: space-between; padding: 19px 26px; border-bottom: 1px solid var(--line); font-size: 12px; color: var(--muted); }
.list-caption span:first-child { color: var(--text); font-weight: 600; }
.journal-entry { display: flex; align-items: center; gap: 28px; min-height: 132px; padding: 24px 28px; text-decoration: none; color: inherit; transition: background .16s ease; border-bottom: 1px solid var(--line); }
.journal-entry:last-child { border-bottom: 0; }
.journal-entry:hover { background: #fcfaf6; }
.journal-entry:focus-visible { outline: 2px solid var(--accent); outline-offset: -3px; }
.entry-date { flex: 0 0 70px; display: flex; align-items: center; flex-direction: column; gap: 6px; }
.entry-date strong { font-size: 31px; line-height: 1; font-weight: 500; font-variant-numeric: tabular-nums; letter-spacing: -1.5px; }
.entry-date span { font-size: 10px; color: var(--muted); letter-spacing: .4px; }
.entry-body { flex: 1; min-width: 0; }
.entry-body h2 { font-size: 16px; font-weight: 600; margin: 0 0 8px; overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.entry-body p { font-size: 13px; line-height: 1.7; color: var(--muted); overflow: hidden; white-space: nowrap; text-overflow: ellipsis; margin: 0 0 10px; }
.entry-meta { display: flex; align-items: center; font-size: 11px; color: var(--muted); }
.meta-dot { margin: 0 8px; }
.today-dot { width: 5px; height: 5px; border-radius: 50%; background: var(--accent); margin-right: 6px; }
.entry-arrow { color: #bbb9b1; font-size: 14px; }
.journal-entry:hover .entry-arrow { color: var(--accent); }
.pager { border-top: 1px solid var(--line); padding: 15px 24px; display: flex; align-items: center; justify-content: space-between; color: var(--muted); font-size: 12px; }
.journal-empty { min-height: 390px; }
.empty-note { background: var(--accent-soft); color: var(--accent); width: 60px; height: 66px; display: grid; place-items: center; border-radius: 14px; margin: 0 auto 18px; transform: rotate(-4deg); }
.empty-note .el-icon { font-size: 30px; margin: 0; color: var(--accent); }
.journal-empty .secondary-button { margin-top: 22px; }
.journal-footnote { text-align: center; color: #a09d94; font-size: 11px; margin-top: 25px; letter-spacing: 1px; }
.skeleton-row { display: flex; gap: 28px; padding: 27px; border-bottom: 1px solid var(--line); }
.skeleton-row > i { width: 70px; height: 70px; }
.skeleton-row > div { flex: 1; padding-top: 8px; }
.skeleton-row i { display: block; background: var(--sidebar); border-radius: 6px; }
.skeleton-row > div i:first-child { width: 30%; height: 14px; margin-bottom: 16px; }
.skeleton-row > div i:last-child { width: 70%; height: 10px; }
.visually-hidden { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip: rect(0, 0, 0, 0); white-space: nowrap; border: 0; }
@media (max-width: 820px) { .journal-entry { padding: 20px 18px; gap: 16px; } .entry-date { flex-basis: 55px; } .entry-date strong { font-size: 27px; } .list-caption { padding: 17px 20px; } }
</style>
