const fs = require('node:fs/promises')
const path = require('node:path')
const { randomUUID } = require('node:crypto')
const { replaceSyncedFile } = require('./atomic-file')
const { deadlineInfo, decorateTodo, sourceRevision, taskStatus } = require('./learning-policy')
const { businessDate } = require('./learning-guards')
const todoMutations = require('./todo-mutations')

class LocalDataError extends Error {}
const clone = value => JSON.parse(JSON.stringify(value))
function dateKey(value = new Date()) {
  return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
}
function validDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const parsed = new Date(y, m - 1, d, 12)
  return y >= 1000 && y <= 9999 && dateKey(parsed) === value
}
function previousDay(value) {
  const [y, m, d] = value.split('-').map(Number)
  return dateKey(new Date(y, m - 1, d - 1, 12))
}
function text(value, max, label, required = false) {
  if (typeof value !== 'string' || value.length > max || (required && !value.trim())) throw new LocalDataError(`${label}格式不正确，或超出长度限制。`)
  return value
}
function assertDate(value) {
  if (!validDate(value)) throw new LocalDataError('请选择有效日期。')
  return value
}
function emptyState() {
  return { version: 1, settings: { nickname: '我' }, nextIds: { diary: 1, todo: 1 }, diaries: [], todos: [], checkins: [] }
}
function validateState(state) {
  if (!state || ![1, 2].includes(state.version) || !state.settings || typeof state.settings.nickname !== 'string' || !state.nextIds || !Array.isArray(state.diaries) || !Array.isArray(state.todos) || !Array.isArray(state.checkins)) throw new Error('Invalid data format')
  text(state.settings.nickname, 50, '昵称', true)
  for (const [kind, rows] of [['diary', state.diaries], ['todo', state.todos]]) {
    if (!Number.isSafeInteger(state.nextIds[kind]) || state.nextIds[kind] <= 0) throw new Error('Invalid counter')
    const ids = new Set()
    for (const row of rows) {
      if (!row || !Number.isSafeInteger(row.id) || row.id <= 0 || ids.has(row.id) || row.id >= state.nextIds[kind]) throw new Error('Invalid id')
      ids.add(row.id)
      if (kind === 'diary') {
        assertDate(row.diaryDate); text(row.title, 200, '标题'); text(row.content, 1000000, '正文'); text(row.summary, 10000, '复盘')
      } else {
        text(row.content, 500, '待办', true)
        if (![0, 1].includes(row.status) || ![1, 2, 3].includes(row.priority)) throw new Error('Invalid todo')
        if (row.dueDate !== null) assertDate(row.dueDate)
        if (row.plannedDate) assertDate(row.plannedDate)
      }
    }
  }
  if (new Set(state.diaries.map(row => row.diaryDate)).size !== state.diaries.length || new Set(state.checkins).size !== state.checkins.length) throw new Error('Duplicate date')
  state.checkins.forEach(assertDate)
  todoMutations.validateMetadata(state)
  return state
}

function createLocalStore(directory, options = {}) {
  const upgradeCopy = require('./upgrade-copy')
  const dataPath = path.join(directory, 'notes.json')
  const backupPath = path.join(directory, 'notes.previous.json')
  const migrationPath = path.join(directory, 'notes.v1-backup.json')
  const io = options.io || fs
  const now = options.now || (() => new Date())
  const assertWritable = options.assertWritable || (() => {})
  let tail = Promise.resolve()
  const queue = action => {
    const result = tail.then(() => action())
    tail = result.catch(() => {})
    return result
  }
  async function read(forWrite = false) {
    let source, captured = null
    try {
      if (forWrite) {
        captured = await upgradeCopy.capture(dataPath, { io, limit: require('./restore-input').LIMITS.notesBytes })
        if (captured) source = captured.bytes.toString('utf8')
      } else source = await io.readFile(dataPath, 'utf8')
    }
    catch (error) {
      if (forWrite || error.code !== 'ENOENT') throw error
    }
    if (source === undefined) {
      for (const copy of [backupPath, migrationPath]) {
        try { await io.lstat(copy) }
        catch (backupError) { if (backupError.code === 'ENOENT') continue; throw backupError }
        throw new LocalDataError('主数据文件缺失，仍有历史副本；未初始化空库，请保留文件后恢复备份。')
      }
      const state = emptyState()
      return forWrite ? { state, captured: null } : state
    }
    try {
      const state = validateState(JSON.parse(source))
      if (state.version === 2) require('./restore-input').validateNotesInput(state)
      return forWrite ? { state, captured } : state
    }
    catch { throw new LocalDataError('本机数据文件无法读取，已停止写入以保留原文件。请在设置中打开数据文件夹，检查 notes.json 和上一版备份。') }
  }
  async function write(state, captured) {
    await assertWritable()
    validateState(state)
    const serialized = JSON.stringify(state, null, 2)
    if (state.version === 2) {
      const boundary = require('./restore-input')
      boundary.validateNotesInput(state)
      if (Buffer.byteLength(serialized) > boundary.LIMITS.notesBytes) throw new LocalDataError('记录超过备份恢复容量，未写入本次修改。')
    }
    await io.mkdir(directory, { recursive: true })
    let preserved = null
    const guard = async () => {
      await assertWritable()
      await upgradeCopy.assertCaptured(dataPath, captured, { io })
      if (preserved) await upgradeCopy.assertCaptured(preserved.file, preserved, { io })
      await assertWritable()
    }
    await guard()
    if (state.version === 2 && captured && JSON.parse(captured.bytes).version === 1) {
      preserved = await upgradeCopy.preserve(captured, migrationPath, { io, beforeWrite: assertWritable })
    }
    const temporary = path.join(directory, `notes-${randomUUID()}.tmp`)
    let handle
    try {
      handle = await io.open(temporary, 'wx')
      await handle.writeFile(serialized, 'utf8')
      await handle.sync()
      await handle.close(); handle = null
      await guard()
      if (captured) await io.copyFile(dataPath, backupPath)
      await replaceSyncedFile(temporary, dataPath, { io, beforeAttempt: guard })
    } finally {
      if (handle) await handle.close().catch(() => {})
      await io.unlink(temporary).catch(() => {})
    }
  }
  function monthPrefix(params) {
    const year = Number(params.year), month = Number(params.month)
    if (!Number.isInteger(year) || year < 1000 || year > 9999 || !Number.isInteger(month) || month < 1 || month > 12) throw new LocalDataError('月份格式不正确。')
    return `${year}-${String(month).padStart(2, '0')}`
  }
  function paged(rows, params) {
    const page = Number(params.page ?? 1), size = Number(params.size ?? 20)
    if (!Number.isSafeInteger(page) || page < 1 || !Number.isInteger(size) || size < 1 || size > 100) throw new LocalDataError('分页参数不正确。')
    return { records: rows.slice((page - 1) * size, page * size), total: rows.length, current: page, size }
  }
  async function dispatch({ method, url, data, params = {} } = {}) {
    const capturedState = method === 'GET' ? null : await read(true)
    const state = capturedState ? capturedState.state : await read()
    const today = businessDate(now())
    const timestamp = now().toISOString()
    const payload = data || {}
    if ((method === 'POST' && url === '/todo') || (['PUT', 'DELETE'].includes(method) && /^\/todo\/\d+(\/complete)?$/.test(url))) {
      try {
        const mutation = todoMutations.apply(state, method, url, data, timestamp)
        if (!mutation.duplicate) await write(mutation.state, capturedState.captured)
        return clone(mutation.result)
      } catch (error) {
        if (error instanceof todoMutations.TodoMutationError) { const safe = new LocalDataError(error.message); safe.code = error.code; throw safe }
        throw error
      }
    }
    let result = null, changed = false
    if (method === 'GET' && url === '/local/settings') return clone(state.settings)
    if (method === 'PUT' && url === '/local/settings') {
      state.settings.nickname = text(payload.nickname, 50, '昵称', true).trim(); result = state.settings; changed = true
    } else if (method === 'GET' && url === '/diary/list') {
      return clone(paged([...state.diaries].sort((a, b) => b.diaryDate.localeCompare(a.diaryDate)), params))
    } else if (method === 'GET' && url === '/diary/calendar') {
      const prefix = monthPrefix(params); return state.diaries.map(row => row.diaryDate).filter(value => value.startsWith(prefix)).sort()
    } else if (method === 'GET' && /^\/diary\/\d{4}-\d{2}-\d{2}$/.test(url)) {
      const date = assertDate(url.slice(7)); return clone(state.diaries.find(row => row.diaryDate === date) || null)
    } else if (method === 'POST' && url === '/diary') {
      const date = assertDate(payload.diaryDate)
      const fields = { diaryDate: date, title: text(payload.title ?? '', 200, '标题').trim() || date, content: text(payload.content ?? '', 1000000, '正文'), summary: text(payload.summary ?? '', 10000, '复盘'), updateTime: timestamp }
      const existing = state.diaries.find(row => row.diaryDate === date)
      if (existing) Object.assign(existing, fields)
      else state.diaries.push({ id: state.nextIds.diary++, createTime: timestamp, ...fields })
      changed = true
    } else if (method === 'DELETE' && /^\/diary\/\d+$/.test(url)) {
      const id = Number(url.slice(7)); if (!state.diaries.some(row => row.id === id)) throw new LocalDataError('这篇日记已不存在。')
      state.diaries = state.diaries.filter(row => row.id !== id); changed = true
    } else if (method === 'GET' && url === '/checkin/calendar') {
      const prefix = monthPrefix(params); return state.checkins.filter(value => value.startsWith(prefix)).sort()
    } else if (method === 'GET' && (url === '/checkin/stats' || url === '/checkin/status')) {
      const checkedToday = state.checkins.includes(today)
      let cursor = checkedToday ? today : previousDay(today), streakDays = 0
      const dates = new Set(state.checkins)
      while (dates.has(cursor)) { streakDays++; cursor = previousDay(cursor) }
      return { checkedToday, streakDays, totalDays: state.checkins.length }
    } else if (method === 'POST' && url === '/checkin') {
      if (params.date && params.date !== today) throw new LocalDataError('当前只支持今日打卡。')
      if (!state.checkins.includes(today)) { state.checkins.push(today); changed = true }
    } else if (method === 'GET' && url === '/todo/today') {
      return clone(state.todos.filter(row => row.status === 0 && ((deadlineInfo(row, state).value && deadlineInfo(row, state).value <= today) || row.plannedDate === today)).sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.priority - b.priority || b.id - a.id).map(row => decorateTodo(row, state)))
    } else if (method === 'GET' && url === '/todo/list') {
      const status = params.status === undefined || params.status === null ? undefined : Number(params.status)
      if (status !== undefined && ![0, 1].includes(status)) throw new LocalDataError('待办筛选条件不正确。')
      return clone(paged(state.todos.map(row => decorateTodo(row, state)).filter(row => status === undefined || row.status === status).sort((a, b) => a.status - b.status || b.id - a.id), params))
    } else throw new LocalDataError('本地版不支持这项操作。')
    if (changed) await write(state, capturedState.captured)
    return clone(result)
  }
  return {
    directory,
    assertWritable,
    drain: () => tail,
    withSnapshot: action => queue(async () => action(clone(await read()))),
    snapshot: () => queue(async () => clone(await read())),
    importLearningTask: task => queue(async () => {
      if (taskStatus(task) === 'cancelled') throw new LocalDataError('已取消任务不能加入待办，请先重开。')
      const { state, captured } = await read(true)
      const existing = state.todos.find(row => row.learningTaskId === task.id || row.id === task.sourceTodoId)
      if (existing) return clone(existing)
      // Re-check under the same queue as the write, not only in the caller.
      if (task.actionVerified === false) throw new LocalDataError('任务尚未核验，请先采纳为个人任务。')
      if (task.actionVerified && !task.manualTask) for (const source of task.sources || []) {
        const current = (source.kind === 'diary' ? state.diaries : state.todos).find(row => row.id === source.id)
        if (!current || sourceRevision(current, source.kind) !== source.revision) throw new LocalDataError('任务来源已变更，请重新分析。')
      }
      const row = { id: state.nextIds.todo++, learningTaskId: task.id, content: text(task.title, 500, '待办', true), dueDate: task.deadline && task.fields?.deadline?.status === 'verified' ? assertDate(task.deadline) : null, plannedDate: task.date ? assertDate(task.date) : null, deadlineOrigin: task.fields?.deadline?.origin === 'user' ? 'user' : 'record', deadlineEvidence: task.fields?.deadline?.evidence || null, priority: task.priority, status: task.completed ? 1 : 0, createTime: now().toISOString(), updateTime: now().toISOString() }
      if (state.version === 2) row.todoRevision = 1
      state.todos.push(row)
      await write(state, captured)
      return clone(row)
    }),
    request: value => queue(() => dispatch(value)),
    info: () => queue(async () => {
      // The location remains available even if the primary file is damaged.
      const backup = await io.stat(backupPath).catch(() => null)
      return { dataPath, backupPath, lastBackupAt: backup?.mtime.toISOString() || null }
    }),
    backup: () => queue(async () => {
      await assertWritable()
      const state = await read()
      const folder = path.join(directory, 'backups')
      await assertWritable()
      await io.mkdir(folder, { recursive: true })
      const filePath = path.join(folder, `notes-${now().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.json`)
      await assertWritable()
      await io.writeFile(filePath, JSON.stringify(state, null, 2), { encoding: 'utf8', flag: 'wx' })
      return { filePath }
    })
  }
}
module.exports = { createLocalStore, LocalDataError, dateKey, validateState }
