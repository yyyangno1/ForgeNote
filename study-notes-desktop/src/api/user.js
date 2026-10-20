import request from './request'

export const userApi = {
  register: (data) => request.post('/user/register', data),
  login: (data) => request.post('/user/login', data),
  getUserInfo: () => request.get('/user/info'),
  updatePassword: (oldPassword, newPassword) =>
    request.put('/user/password', null, { params: { oldPassword, newPassword } })
}
