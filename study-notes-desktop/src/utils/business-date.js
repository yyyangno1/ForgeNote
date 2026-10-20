// Match the main-process business day; user-entered date-only values are never shifted.
export function businessDate(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(value)
  const get = type => parts.find(part => part.type === type).value
  return get('year') + '-' + get('month') + '-' + get('day')
}
