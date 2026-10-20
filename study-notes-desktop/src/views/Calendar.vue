<template>
  <div class="page-container calendar-page">
    <header class="page-header">
      <div><p class="eyebrow">日积月累</p><h1 class="page-title">学习日历</h1><p class="page-subtitle">每一个留下记录的日子，都算数。</p></div>
      <button class="secondary-button" type="button" @click="goToday">回到今天</button>
    </header>

    <section class="selected-day panel" aria-live="polite">
      <div class="selected-date-badge" aria-hidden="true"><span>{{ selectedMonth }}</span><strong>{{ selectedDay }}</strong></div>
      <div class="selected-day-copy"><h2>{{ selectedLabel }}<span v-if="selectedDate === today" class="today-label">今天</span></h2><p v-if="loading">正在读取这一天的记录…</p><p v-else-if="error">记录暂时无法读取，可重新加载。</p><p v-else>{{ selectedDescription }}</p></div>
      <button class="secondary-button" type="button" @click="openDiary"><el-icon><EditPen /></el-icon>{{ !loading && !error && diaryDates.has(selectedDate) ? '打开日记' : '记录这一天' }}</button>
    </section>

    <div v-if="error" class="error-banner" role="alert"><span>{{ error }}</span><button type="button" @click="loadMarks">重新加载</button></div>

    <section class="panel calendar-panel" :aria-busy="loading">
      <div class="calendar-toolbar">
        <div class="month-heading"><h2>{{ monthLabel }}</h2><span v-if="loading" class="month-caption" role="status">正在读取记录…</span><span v-else-if="!error" class="month-caption">本月 {{ monthDiaryCount }} 篇日记 · {{ monthCheckInCount }} 天打卡</span></div>
        <div class="month-controls"><button class="icon-button" type="button" aria-label="上个月" @click="moveMonth(-1)"><el-icon><ArrowLeft /></el-icon></button><button class="icon-button" type="button" aria-label="下个月" @click="moveMonth(1)"><el-icon><ArrowRight /></el-icon></button></div>
      </div>

      <div class="weekdays" aria-hidden="true"><span v-for="weekday in weekdays" :key="weekday">{{ weekday }}</span></div>
      <div class="calendar-grid" role="group" :aria-label="`${monthLabel}，选择日期`">
        <button v-for="day in days" :key="day.date" type="button" class="day-cell" :class="{ 'outside-month': !day.inMonth, 'is-today': day.date === today, 'is-selected': day.date === selectedDate }" :aria-pressed="day.date === selectedDate" :aria-label="dayLabel(day)" :aria-current="day.date === today ? 'date' : undefined" @click="selectDay(day)">
          <span class="day-number">{{ day.number }}</span>
          <span class="day-marks" aria-hidden="true"><i v-if="!loading && !error && diaryDates.has(day.date)" class="mark diary-mark" /><i v-if="!loading && !error && checkInDates.has(day.date)" class="mark checkin-mark" /></span>
        </button>
      </div>
      <div class="calendar-legend"><span><i class="mark diary-mark" />有日记</span><span><i class="mark checkin-mark" />已打卡</span><span class="legend-hint">选择一天，回看你的记录</span></div>
    </section>

  </div>
</template>

<script setup>
import { computed, onMounted, onBeforeUnmount, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import dayjs from 'dayjs'
import { businessDate } from '@/utils/business-date'
import { diaryApi } from '@/api/diary'
import { checkInApi } from '@/api/checkin'

const router = useRouter()
const today = ref(businessDate())
const month = ref(dayjs(businessDate()).startOf('month').format('YYYY-MM-DD'))
const selectedDate = ref(today.value)
const diaryDates = ref(new Set())
const checkInDates = ref(new Set())
const loading = ref(false)
const error = ref('')
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
let requestId = 0
let dateTimer
function refreshDate() { today.value = businessDate() }
const monthLabel = computed(() => dayjs(month.value).format('YYYY 年 M 月'))
const monthPrefix = computed(() => dayjs(month.value).format('YYYY-MM'))
const monthDiaryCount = computed(() => [...diaryDates.value].filter(date => date.startsWith(monthPrefix.value)).length)
const monthCheckInCount = computed(() => [...checkInDates.value].filter(date => date.startsWith(monthPrefix.value)).length)
const days = computed(() => {
  const first = dayjs(month.value)
  const start = first.subtract((first.day() + 6) % 7, 'day')
  return Array.from({ length: 42 }, (_, index) => {
    const date = start.add(index, 'day')
    return { date: date.format('YYYY-MM-DD'), number: date.date(), inMonth: date.month() === first.month() }
  })
})
const selectedMonth = computed(() => dayjs(selectedDate.value).format('M 月'))
const selectedDay = computed(() => dayjs(selectedDate.value).date())
const selectedLabel = computed(() => {
  const date = dayjs(selectedDate.value)
  return `${date.format('M 月 D 日')}，${weekdays[(date.day() + 6) % 7]}`
})
const selectedDescription = computed(() => {
  const diary = diaryDates.value.has(selectedDate.value)
  const checked = checkInDates.value.has(selectedDate.value)
  if (diary && checked) return '写过日记，也完成了打卡。'
  if (diary) return '这一天有一篇日记，点开重温一下。'
  if (checked) return '这一天已打卡，还没有留下日记。'
  return '这一天还没有记录，想写些什么？'
})

async function loadMarks() {
  const id = ++requestId
  loading.value = true
  error.value = ''
  // Include adjacent months so every visible date has accurate markers.
  const months = [...new Set(days.value.map(day => day.date.slice(0, 7)))]
  try {
    const records = await Promise.all(months.map(async (value) => {
      const [year, number] = value.split('-').map(Number)
      return Promise.all([diaryApi.getCalendar(year, number), checkInApi.getCalendar(year, number)])
    }))
    if (id !== requestId) return
    diaryDates.value = new Set(records.flatMap(([diaries]) => diaries || []))
    checkInDates.value = new Set(records.flatMap(([, checkins]) => checkins || []))
  } catch {
    if (id === requestId) error.value = '暂时无法读取日历，请重试；详细原因见上方提示。'
  } finally {
    if (id === requestId) loading.value = false
  }
}
function moveMonth(amount) {
  month.value = dayjs(month.value).add(amount, 'month').startOf('month').format('YYYY-MM-DD')
  selectedDate.value = month.value
}
function goToday() {
  today.value = businessDate()
  const targetMonth = dayjs(businessDate()).startOf('month').format('YYYY-MM-DD')
  selectedDate.value = today.value
  if (month.value === targetMonth) loadMarks()
  else month.value = targetMonth
}
function selectDay(day) {
  selectedDate.value = day.date
  if (!day.inMonth) month.value = dayjs(day.date).startOf('month').format('YYYY-MM-DD')
}
function dayLabel(day) {
  const marks = loading.value || error.value ? '' : `${diaryDates.value.has(day.date) ? '，有日记' : ''}${checkInDates.value.has(day.date) ? '，已打卡' : ''}`
  return `${dayjs(day.date).format('YYYY年M月D日')}${day.date === today.value ? '，今天' : ''}${marks}`
}
function openDiary() { router.push(`/diary/${selectedDate.value}`) }
watch(month, loadMarks, { immediate: true })
onMounted(() => { dateTimer = setInterval(refreshDate, 30000); window.addEventListener('focus', refreshDate) })
onBeforeUnmount(() => { requestId += 1; clearInterval(dateTimer); window.removeEventListener('focus', refreshDate) })
</script>

<style scoped>
.calendar-page { max-width: 1100px; margin: 0 auto; }
.calendar-panel { overflow: hidden; padding: 24px 28px 16px; }
.calendar-toolbar { display: flex; justify-content: space-between; align-items: center; gap: 20px; margin-bottom: 26px; }
.month-heading { display: flex; align-items: baseline; flex-wrap: wrap; gap: 15px; }
.month-heading h2 { font-size: 20px; font-weight: 600; letter-spacing: -.5px; }
.month-caption { font-size: 12px; color: var(--muted); }
.month-controls { display: flex; gap: 6px; flex-shrink: 0; }
.weekdays, .calendar-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
.weekdays { margin-bottom: 12px; text-align: center; font-size: 11px; color: var(--muted); }
.calendar-grid { border-top: 1px solid var(--line); }
.day-cell { min-width: 0; min-height: 76px; padding: 12px 4px 7px; background: transparent; border: 0; border-bottom: 1px solid var(--line); color: var(--text); cursor: pointer; display: flex; flex-direction: column; align-items: center; gap: 7px; transition: background .15s; }
.day-cell:hover { background: var(--bg); }
.day-cell:focus-visible { outline: 2px solid var(--accent); outline-offset: -3px; border-radius: 5px; }
.day-number { width: 31px; height: 31px; border-radius: 50%; display: grid; place-items: center; font-size: 13px; }
.outside-month { color: #c2c0b7; }
.is-today .day-number { color: var(--accent); box-shadow: inset 0 0 0 1px var(--accent); }
.is-selected { background: #f9f6ee; }
.is-selected .day-number { background: var(--accent); color: white; box-shadow: none; }
.day-marks { display: flex; align-items: center; justify-content: center; gap: 4px; height: 6px; }
.mark { display: inline-block; width: 5px; height: 5px; flex: 0 0 5px; border-radius: 50%; }
.diary-mark { background: var(--accent); }
.checkin-mark { background: var(--green); }
.calendar-legend { display: flex; align-items: center; gap: 18px; padding-top: 16px; color: var(--muted); font-size: 11px; }
.calendar-legend > span { display: flex; align-items: center; gap: 6px; }
.calendar-legend .legend-hint { margin-left: auto; }
.selected-day { display: flex; align-items: center; gap: 18px; margin-bottom: 18px; padding: 14px 24px; }
.selected-date-badge { display: flex; flex-direction: column; align-items: center; justify-content: center; min-width: 53px; min-height: 60px; border-radius: 10px; background: var(--bg); }
.selected-date-badge span { font-size: 10px; color: var(--muted); }
.selected-date-badge strong { font-size: 25px; font-weight: 500; }
.selected-day-copy { min-width: 0; flex: 1; }
.selected-day-copy h2 { font-size: 14px; font-weight: 600; }
.selected-day-copy p { margin-top: 7px; color: var(--muted); font-size: 12px; line-height: 1.6; }
.today-label { margin-left: 9px; color: var(--accent); font-size: 10px; font-weight: 400; }
.selected-day > button { flex-shrink: 0; }
.calendar-page .page-header { margin-bottom: 20px; }
.calendar-toolbar { margin-bottom: 16px; }
.day-cell { min-height: 58px; padding-top: 5px; padding-bottom: 5px; gap: 4px; }
.weekdays, .calendar-legend { font-size: 12px; }
@media (max-width: 1000px) { .calendar-panel { padding: 20px 20px 16px; } .month-heading { flex-direction: column; gap: 7px; } .day-cell { min-height: 56px; } }
@media (max-width: 620px) { .selected-day { flex-wrap: wrap; } .selected-day > button { margin-left: 71px; } .legend-hint { display: none !important; } }
</style>
