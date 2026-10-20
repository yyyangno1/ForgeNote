import { defineStore } from 'pinia'
import { ref } from 'vue'
import { isLocalMode } from '@/config/storage'
import { personalApi } from '@/api/local'

export const useUserStore = defineStore('user', () => {
  const token = ref(isLocalMode ? '' : localStorage.getItem('token') || '')
  const userId = ref(isLocalMode ? '' : localStorage.getItem('userId') || '')
  const username = ref(isLocalMode ? '' : localStorage.getItem('username') || '')
  const nickname = ref(isLocalMode ? '我' : localStorage.getItem('nickname') || '')

  async function loadLocalProfile() {
    const data = await personalApi.getSettings({ silent: true })
    nickname.value = data.nickname
  }
  async function saveLocalProfile(value) {
    const data = await personalApi.saveSettings(value)
    nickname.value = data.nickname
  }

  function setUser(data) {
    token.value = data.token
    userId.value = data.userId
    username.value = data.username
    nickname.value = data.nickname
    localStorage.setItem('token', data.token)
    localStorage.setItem('userId', data.userId)
    localStorage.setItem('username', data.username)
    localStorage.setItem('nickname', data.nickname)
  }

  function logout() {
    token.value = ''
    userId.value = ''
    username.value = ''
    nickname.value = ''
    localStorage.removeItem('token')
    localStorage.removeItem('userId')
    localStorage.removeItem('username')
    localStorage.removeItem('nickname')
  }

  return { token, userId, username, nickname, setUser, logout, loadLocalProfile, saveLocalProfile }
})
