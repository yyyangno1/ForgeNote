import request from './request'

export const diaryApi = {
  saveOrUpdate: (data) => request.post('/diary', data),
  getByDate: (date) => request.get(`/diary/${date}`),
  getList: (page = 1, size = 10) => request.get('/diary/list', { params: { page, size } }),
  getCalendar: (year, month) => request.get('/diary/calendar', { params: { year, month } }),
  delete: (id) => request.delete(`/diary/${id}`),
  search: (keyword) => request.get('/diary/search', { params: { keyword } })
}
