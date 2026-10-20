// Shared runtime boundary. Candidate model output and durable user data are different schemas.
const SCHEMA_VERSION = 'learning-candidate/1'
const RULE_VERSION = 'personal-rules/5'
const PROMPT_VERSION = 'evidence-planning/2'
const BUSINESS_TIME_ZONE = 'Asia/Shanghai'
function businessDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: BUSINESS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value)
  const get = type => parts.find(part => part.type === type).value
  return get('year') + '-' + get('month') + '-' + get('day')
}
function object(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + ' 必须为对象')
}
function keys(value, allowed, required, label) {
  object(value, label)
  if (Object.keys(value).some(key => !allowed.includes(key)) || required.some(key => !(key in value))) throw new Error(label + ' 字段不符合统一 Schema')
}
function string(value, max, label, nonempty = false) {
  if (typeof value !== 'string' || value.length > max || (nonempty && !value.trim())) throw new Error(label + ' 文本无效')
}
function refs(value) {
  if (!Array.isArray(value) || !value.length || value.length > 10) throw new Error('来源数量无效')
  for (const row of value) {
    keys(row, ['kind', 'id', 'quote'], ['kind', 'id', 'quote'], '来源')
    if (!['diary', 'todo'].includes(row.kind) || !Number.isSafeInteger(row.id) || row.id < 1) throw new Error('来源标识无效')
    string(row.quote, 1200, '引用', true)
  }
}
function extraction(value) {
  keys(value, ['facts', 'observations', 'tasks', 'directionQuestion'], ['facts', 'observations', 'tasks'], '提取结果')
  for (const [name, limit] of [['facts', 60], ['observations', 15], ['tasks', 60]]) {
    if (!Array.isArray(value[name]) || value[name].length > limit) throw new Error(name + ' 数量无效')
    for (const row of value[name]) {
      const allowed = name === 'facts' ? ['text', 'minutes', 'sources'] : name === 'observations' ? ['text', 'uncertainty', 'sources'] : ['title', 'deadline', 'minutes', 'priority', 'sources']
      keys(row, allowed, name === 'observations' ? ['text', 'sources'] : allowed, name)
      string(row[name === 'tasks' ? 'title' : 'text'], 2000, name, true)
      refs(row.sources)
      if (name === 'tasks') {
        if (![1, 2, 3].includes(row.priority)) throw new Error('优先级枚举无效')
        if (row.minutes !== null && (!Number.isInteger(row.minutes) || row.minutes < 5 || row.minutes > 720)) throw new Error('任务估时无效')
        if (row.deadline !== null && (typeof row.deadline !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(row.deadline))) throw new Error('截止日期类型无效')
      }
      if (name === 'facts' && row.minutes !== null && (!Number.isInteger(row.minutes) || row.minutes < 0 || row.minutes > 1440)) throw new Error('事实时长无效')
      if (row.uncertainty !== undefined) string(row.uncertainty, 2000, '不确定性')
    }
  }
  if (value.directionQuestion != null) {
    const row = value.directionQuestion
    keys(row, ['text', 'reason', 'sources', 'options'], ['text', 'reason', 'sources', 'options'], '方向问题')
    string(row.text, 500, '问题', true); string(row.reason, 2000, '依据'); refs(row.sources)
    if (!Array.isArray(row.options) || row.options.length < 2 || row.options.length > 3) throw new Error('方向选项无效')
    row.options.forEach(option => string(option, 200, '选项', true))
  }
}
function plan(value) {
  keys(value, ['review', 'suggestion', 'estimates'], ['review', 'suggestion', 'estimates'], '规划结果')
  string(value.review, 12000, '复盘'); string(value.suggestion, 12000, '建议')
  if (!Array.isArray(value.estimates) || value.estimates.length > 1000) throw new Error('估时列表无效')
  for (const row of value.estimates) {
    keys(row, ['taskId', 'minutes'], ['taskId', 'minutes'], '估时')
    string(row.taskId, 200, '任务标识', true)
    if (!Number.isInteger(row.minutes) || row.minutes < 5 || row.minutes > 720) throw new Error('估时无效')
  }
}
// Diaries conventionally omit "我". Explicit other actors or wishes cannot confer ownership.
function actorIntent(part) {
  const context = part.context || part.text || ''
  // Retain the sentence subject across comma clauses. Object-first technical names
  // (e.g. Vue必须明天...) are not an actor name merely because they precede a date.
  const clause = context.replace(/^[\s\-•*]+/, '')
  const prefix = clause.replace(/[\s：:]/g, '').match(/^([\u4e00-\u9fff]+?)(?=今天|明天|昨天|后天)/)?.[1] || clause.match(/^([张王李赵陈刘杨黄周吴徐孙胡朱高林何郭马罗梁宋郑谢韩唐冯于董萧程曹袁邓许傅沈曾彭吕苏卢蒋蔡贾丁魏薛叶阎余潘杜戴夏钟汪田任姜范方石姚谭廖邹熊金陆郝孔白崔康毛邱秦江史顾侯邵孟龙万段雷钱汤尹黎易常武乔贺赖龚文][\u4e00-\u9fff]{1,2})(?=学习|练习|计划)/)?.[1]
  // Parse an anchored declaration; never promote every phrase beginning with 我.
  const selfDeclaration = /^(?:我|本人)(?:已经|目前|现在|接下来|决定|计划|安排|准备|打算|将|会|要|需要|必须|务必|实际|继续|再次)*$/.test(prefix || '')
  const unknownActor = prefix && !selfDeclaration && !/^(?:我|我希望|我准备|我打算|今天|今日|昨天|昨日|明天|实际|继续|计划|准备|打算|接下来|下一步|希望|争取|预计|最晚|必须|务必|新一轮|重新开始|再次)$/.test(prefix)
  const foreign = /我(?:的)?(?:家人|父母|父亲|母亲|哥哥|姐姐|弟弟|妹妹|室友|伙伴|同伴|队友)|小[王李张陈刘赵]|(?:张三|李四|王五|赵六|Alice|Bob|Tom)(?:今天|明天|昨天|计划|学习|练习|\s)|同学|同事|朋友|老师|别人|(?:他|她|你)(?:们)?(?:今天|明天|昨天|计划|学习|练习|负责|的任务)|(?:说|表示|告诉我)[：:]/.test(context)
  const shared = /我们|咱们|大家|团队|一起/.test(context)
  const wish = /希望|想要|想学|愿望|有兴趣|感兴趣|也许|可能|考虑|建议/.test(context)
  return { owner: foreign || unknownActor ? 'other_or_unknown' : shared ? 'shared' : 'self', intentType: wish ? 'wish' : 'action', eligible: !foreign && !unknownActor && !shared && !wish }
}
module.exports = { SCHEMA_VERSION, RULE_VERSION, PROMPT_VERSION, BUSINESS_TIME_ZONE, businessDate, extraction, plan, actorIntent }
