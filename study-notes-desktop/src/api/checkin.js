import request from './request'

export const checkInApi = {
  checkIn: (date) => request.post('/checkin', null, { params: date ? { date } : {} }),
  getStatus: () => request.get('/checkin/status'),
  getStats: () => request.get('/checkin/stats'),
  getCalendar: (year, month) => request.get('/checkin/calendar', { params: { year, month } })
}
