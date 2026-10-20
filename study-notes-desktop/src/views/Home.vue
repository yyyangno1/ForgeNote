<template>
  <div class="page-container today-page">
    <div class="today-inner">
      <header class="page-header">
        <div><span class="eyebrow">{{ dateLabel }}</span><h1 class="page-title">今天，也有新的收获。</h1><p class="page-subtitle">留一点时间，记录自己的进步。</p></div>
        <RouterLink :to="'/diary/' + today" class="primary-button"><el-icon><EditPen /></el-icon>写今日日记</RouterLink>
      </header>
      <div v-if="error" class="error-banner" role="alert"><span>暂时无法读取今天的记录，请重试；详细原因见上方提示。</span><button @click="load">重新加载</button></div>
      <div class="overview" aria-label="学习概览">
        <div class="overview-item"><span class="overview-icon"><el-icon><Reading /></el-icon></span><div><span>已记录</span><p>{{ loading || error ? '—' : diaryCount }} <small>篇日记</small></p></div></div>
        <div class="overview-item"><span class="overview-icon green"><el-icon><CircleCheck /></el-icon></span><div><span>连续坚持</span><p>{{ loading || error ? '—' : stats.streakDays }} <small>天</small></p></div></div>
        <div class="overview-item"><span class="overview-icon neutral"><el-icon><List /></el-icon></span><div><span>今日待完成</span><p>{{ loading || error ? '—' : todos.length }} <small>件事</small></p></div></div>
      </div>
      <div v-if="loading" class="empty-state" role="status">正在整理你的学习记录…</div>
      <template v-else-if="!error">
        <div class="today-grid">
          <section class="daily-note">
            <div class="section-heading"><h2>今日一页</h2><span>{{ todayDiary ? '已记录' : '等待落笔' }}</span></div>
            <span class="note-date">{{ dayjs(today).format('MM / DD') }}</span>
            <h3>{{ todayDiary?.title || '从一句话开始。' }}</h3>
            <p class="note-excerpt">{{ excerpt(todayDiary?.content) || '今天学到了什么？遇到了什么问题？\n把此刻的想法，留给以后的自己。' }}</p>
            <RouterLink :to="'/diary/' + today" class="note-link">{{ todayDiary ? '继续编辑' : '开始记录' }}<el-icon><Right /></el-icon></RouterLink>
            <div class="paper-line"></div>
          </section>
          <section class="checkin-panel">
            <div class="section-heading"><h2>一点坚持</h2><span>本周</span></div>
            <div class="week-strip"><div v-for="day in weekDays" :key="day.date" :class="['week-day', { checked: checkDates.has(day.date), current: day.date === today }]"><span>{{ day.label }}</span><span class="week-dot"><el-icon v-if="checkDates.has(day.date)"><Check /></el-icon><span v-else>{{ day.number }}</span></span></div></div>
            <p class="checkin-caption">{{ stats.checkedToday ? '今天的努力，已经留下印记。' : '无需完美，每天前进一点就好。' }}</p>
            <button :class="['checkin-button', { checked: stats.checkedToday }]" :disabled="checking || stats.checkedToday" @click="checkIn"><el-icon><CircleCheck /></el-icon>{{ checking ? '正在打卡…' : stats.checkedToday ? '今日已打卡' : '完成今日打卡' }}</button>
            <p class="total-days">累计打卡 {{ stats.totalDays }} 天</p>
          </section>
        </div>
        <section class="today-todos">
          <div class="section-heading"><div class="heading-inline"><h2>今天的小目标</h2><span class="count">{{ todos.length }}</span></div><RouterLink to="/todo" class="subtle-link">全部待办 <el-icon><ArrowRight /></el-icon></RouterLink></div>
          <div v-if="!todos.length" class="quiet-empty"><el-icon><CircleCheck /></el-icon><div><strong>今天的清单很轻盈</strong><p>给自己留一个小目标，也留一点空白。</p></div><RouterLink to="/todo" class="secondary-button">添加待办</RouterLink></div>
          <div v-else class="task-list"><div v-for="todo in todos.slice(0, 4)" :key="todo.id" class="task-row"><button class="round-check" :disabled="busyTodos.has(todo.id)" :aria-label="'完成：' + todo.content" @click="completeTodo(todo)"><el-icon v-if="busyTodos.has(todo.id)"><Loading /></el-icon></button><span class="task-content">{{ todo.content }}</span><span class="task-date">{{ todo.effectiveDeadline === null ? '今日计划' : dueLabel(todo.effectiveDeadline || todo.dueDate) }}</span></div></div>
          <RouterLink v-if="todos.length > 4" to="/todo" class="more-link">还有 {{ todos.length - 4 }} 项，查看完整清单</RouterLink>
        </section>
        <footer class="today-footer"><span></span>每一小步，都算数。<span></span></footer>
      </template>
    </div>
  </div>
</template>
<script setup>
import { computed, onMounted, onUnmounted, reactive, ref } from 'vue'
import dayjs from 'dayjs'
import { businessDate } from '@/utils/business-date'
import { ElMessage } from 'element-plus'
import { diaryApi } from '@/api/diary'
import { todoApi } from '@/api/todo'
import { checkInApi } from '@/api/checkin'
const today = ref(businessDate())
const dateLabel = computed(() => dayjs(today.value).format('M月D日 · dddd'))
const stats = reactive({ checkedToday: false, streakDays: 0, totalDays: 0 })
const todos = ref([])
const todayDiary = ref(null)
const diaryCount = ref(0)
const checkDates = ref(new Set())
const loading = ref(true)
const error = ref(false)
const checking = ref(false)
const busyTodos = ref(new Set())
let generation = 0
let timer
const weekDays = computed(() => {
  const start = dayjs(today.value).subtract((dayjs(today.value).day() + 6) % 7, 'day')
  return ['一', '二', '三', '四', '五', '六', '日'].map((label, i) => ({ label, date: start.add(i, 'day').format('YYYY-MM-DD'), number: start.add(i, 'day').date() }))
})
function excerpt(value) { return (value || '').replace(/[#*`>]/g, '').slice(0, 140) }
function dueLabel(date) { return !date ? '未设日期' : date < today.value ? '已逾期' : '今天' }
async function load() {
  const current = ++generation
  loading.value = true; error.value = false
  try {
    const months = [...new Set(weekDays.value.map(day => day.date.slice(0, 7)))]
    const [s, t, d, list, marks] = await Promise.all([
      checkInApi.getStats(), todoApi.getToday(), diaryApi.getByDate(today.value), diaryApi.getList(1, 1),
      Promise.all(months.map(month => checkInApi.getCalendar(...month.split('-').map(Number))))
    ])
    if (current !== generation) return
    Object.assign(stats, s); todos.value = t || []; todayDiary.value = d; diaryCount.value = Number(list.total || 0); checkDates.value = new Set(marks.flat())
  } catch { if (current === generation) error.value = true }
  finally { if (current === generation) loading.value = false }
}
async function checkIn() {
  if (checking.value) return
  checking.value = true
  try { await checkInApi.checkIn(); ElMessage.success('今天的坚持，已记录'); await load() } catch { /* request interceptor shows errors */ }
  finally { checking.value = false }
}
async function completeTodo(todo) {
  if (busyTodos.value.has(todo.id)) return
  busyTodos.value.add(todo.id)
  try { await todoApi.toggleComplete(todo); todos.value = todos.value.filter(t => t.id !== todo.id) } catch { /* leave task unchanged */ }
  finally { busyTodos.value.delete(todo.id) }
}
function refreshDate() { const date = businessDate(); if (date !== today.value) { today.value = date; load() } }
onMounted(() => { load(); timer = setInterval(refreshDate, 30000); window.addEventListener('focus', refreshDate) })
onUnmounted(() => { ++generation; clearInterval(timer); window.removeEventListener('focus', refreshDate) })
</script>
<style scoped>
.today-inner { max-width: 1040px; margin: 0 auto; }
.today-page .page-header { margin-bottom: 32px; }
.today-page .page-title { font-size: 29px; letter-spacing: -.8px; }
.overview { display: grid; grid-template-columns: repeat(3, 1fr); border-block: 1px solid var(--line); padding: 23px 0; margin-bottom: 30px; }
.overview-item { display: flex; align-items: center; gap: 13px; padding-left: 25px; border-left: 1px solid var(--line); }
.overview-item:first-child { padding-left: 0; border: 0; }
.overview-icon { width: 39px; height: 39px; display: grid; place-items: center; background: var(--accent-soft); color: var(--accent); border-radius: 11px; font-size: 19px; }
.overview-icon.green { background: #e9efe9; color: var(--green); }.overview-icon.neutral { background: #eeeee9; color: #818875; }
.overview-item div > span { color: var(--muted); font-size: 11px; }.overview-item p { font-size: 26px; margin-top: 3px; font-weight: 500; line-height: 1; font-variant-numeric: tabular-nums; }.overview-item small { color: #8e9185; font-size: 11px; font-weight: 400; margin-left: 4px; }
.today-grid { display: grid; grid-template-columns: 1.2fr 1fr; gap: 24px; }
.section-heading { display: flex; align-items: center; justify-content: space-between; gap: 12px; }.section-heading h2 { font-size: 14px; font-weight: 600; letter-spacing: .4px; }.section-heading > span { color: #a5a292; font-size: 10px; }
.daily-note { position: relative; min-height: 267px; border: 1px solid #e8e1cf; border-radius: 11px; padding: 22px 26px 30px; background: #f8f4e9; overflow: hidden; }
.note-date { display: block; font-size: 10px; letter-spacing: 2px; color: #a99570; margin-top: 28px; }
.daily-note h3 { font-size: 21px; font-weight: 500; margin-top: 9px; line-height: 1.5; overflow-wrap: anywhere; }
.note-excerpt { color: #96917f; font-size: 12px; line-height: 1.9; margin-top: 10px; white-space: pre-line; max-height: 69px; overflow: hidden; }
.note-link { margin-top: 23px; display: inline-flex; gap: 9px; align-items: center; font-size: 12px; color: #9b773b; }
.paper-line { position: absolute; width: 70px; height: 1px; background: #e3d8c0; right: 26px; bottom: 26px; }
.checkin-panel { border: 1px solid var(--line); border-radius: 11px; padding: 22px 24px; background: #fffefa; }
.week-strip { display: grid; grid-template-columns: repeat(7, 1fr); margin-top: 30px; gap: 6px; }.week-day { display: flex; flex-direction: column; align-items: center; gap: 10px; color: #989a91; font-size: 10px; }.week-dot { display: grid; place-items: center; width: 28px; height: 28px; border-radius: 50%; background: #f2f3ec; font-size: 11px; color: #a2a695; }.week-day.checked .week-dot { background: #e0eadf; color: #63825a; }.week-day.current .week-dot { box-shadow: 0 0 0 2px #fffefa, 0 0 0 3px #aebda2; }.week-day.current > span:first-child { color: #66815b; }
.checkin-caption { text-align: center; font-size: 11px; color: #929587; margin-top: 19px; }
.checkin-button { display: flex; gap: 8px; justify-content: center; align-items: center; padding: 10px; width: 100%; margin-top: 20px; background: #eef2e9; border: 1px solid #e3e8db; border-radius: 7px; color: #677d56; font-size: 12px; }.checkin-button:hover:not(:disabled) { background: #e2ebd9; }.checkin-button.checked { opacity: 1; }
.total-days { margin-top: 9px; text-align: center; font-size: 10px; color: #a1a496; }
.today-todos { margin-top: 34px; }.heading-inline { display: flex; align-items: center; gap: 9px; }.count { font-size: 10px; padding: 2px 7px; color: #939389; background: #eeeee8; border-radius: 5px; }
.subtle-link { display: flex; align-items: center; gap: 6px; color: var(--muted); font-size: 11px; }.task-list { margin-top: 15px; }.task-row { display: flex; align-items: center; gap: 12px; min-height: 47px; border-bottom: 1px solid var(--line); }.round-check { display: grid; place-items: center; flex-shrink: 0; border: 1.5px solid #d3d5ca; background: transparent; width: 17px; height: 17px; border-radius: 50%; padding: 0; color: var(--accent); }.round-check:hover { border-color: var(--accent); background: var(--accent-soft); }.task-content { flex: 1; line-height: 1.6; font-size: 12px; overflow-wrap: anywhere; padding: 12px 0; }.task-date { font-size: 10px; color: #a3a295; flex-shrink: 0; }
.quiet-empty { display: flex; align-items: center; gap: 16px; padding: 30px 0; }.quiet-empty > .el-icon { color: #b1b9a6; font-size: 26px; }.quiet-empty strong { font-size: 13px; font-weight: 500; color: #777d6f; }.quiet-empty p { margin-top: 6px; font-size: 11px; color: var(--muted); }.quiet-empty .secondary-button { margin-left: auto; }
.more-link { display: block; margin-top: 12px; font-size: 12px; color: var(--muted); }
.overview-item div > span, .overview-item small, .checkin-caption, .total-days, .subtle-link { font-size: 12px; color: var(--muted); }
.task-content { font-size: 13px; }
.note-excerpt { font-size: 13px; color: #7d796a; }
.task-date { font-size: 11px; color: var(--muted); }
.today-footer { display: flex; align-items: center; justify-content: center; gap: 12px; color: #b1afa4; font-size: 10px; letter-spacing: 1px; margin-top: 38px; }.today-footer span { width: 22px; height: 1px; background: #e5e2d7; }
@media (max-width: 1050px) { .today-grid { gap: 16px; }.daily-note,.checkin-panel { padding-inline: 20px; }.today-page .page-title { font-size: 25px; } }
@media (max-width: 800px) { .today-grid { grid-template-columns: 1fr; }.overview-item { padding-left: 12px; gap: 7px; }.overview-icon { width: 30px; height: 32px; }.today-page .page-header { align-items: flex-start; }.today-page .page-header .primary-button { white-space: nowrap; } }
</style>
