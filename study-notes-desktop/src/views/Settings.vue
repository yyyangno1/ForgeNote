<template>
  <div class="page-container"><div class="settings-inner">
    <header class="page-header"><div><span class="eyebrow">让这里更像你</span><h1 class="page-title">设置</h1><p class="page-subtitle">照顾好你的账号，也照顾好自己的节奏。</p></div></header>
    <section class="settings-section"><h2>个人账号</h2><div class="panel">
      <div class="profile-row"><span class="profile-avatar">{{ initial }}</span><div><strong>{{ user.nickname || user.username }}</strong><p>我的学习空间</p></div><span class="account-badge">已登录</span></div>
      <div class="setting-row"><span>用户名</span><strong>{{ user.username }}</strong></div>
      <div class="setting-row"><span>昵称</span><strong>{{ user.nickname || user.username }}</strong></div>
    </div></section>
    <section class="settings-section"><h2>账号安全</h2><div class="panel password-panel">
      <div class="setting-row"><div><span>修改密码</span><p>使用当前密码验证身份后，设置一个新的密码。</p></div><el-icon><Lock /></el-icon></div>
      <el-form ref="formRef" :model="form" :rules="rules" label-position="top" class="password-form" @submit.prevent="changePassword">
        <el-form-item label="当前密码" prop="oldPassword"><el-input v-model="form.oldPassword" type="password" show-password autocomplete="current-password" placeholder="输入当前密码" /></el-form-item>
        <div class="new-password-row"><el-form-item label="新密码" prop="newPassword"><el-input v-model="form.newPassword" type="password" show-password autocomplete="new-password" placeholder="6–20 个字符" /></el-form-item><el-form-item label="确认新密码" prop="confirmPassword"><el-input v-model="form.confirmPassword" type="password" show-password autocomplete="new-password" placeholder="再次输入新密码" /></el-form-item></div>
        <div class="password-footer"><span v-if="saved" role="status" class="saved"><el-icon><CircleCheck /></el-icon>密码已更新</span><el-button native-type="submit" type="primary" :loading="saving">保存新密码</el-button></div>
      </el-form>
    </div></section>
    <section class="settings-section about-section"><h2>关于</h2><div class="panel"><div class="setting-row"><span>学习记事本 · 个人空间</span><span class="version">1.0</span></div></div><p class="about-note">日记、待办和打卡通过当前账号保存到后端。</p></section>
  </div></div>
</template>
<script setup>
import { computed, reactive, ref } from 'vue'
import { useUserStore } from '@/store/user'
import { userApi } from '@/api/user'
const user = useUserStore()
const initial = computed(() => (user.nickname || user.username || '我').slice(0, 1).toUpperCase())
const saving = ref(false)
const saved = ref(false)
const formRef = ref()
const form = reactive({ oldPassword: '', newPassword: '', confirmPassword: '' })
const rules = {
  oldPassword: [{ required: true, message: '请输入当前密码', trigger: 'blur' }],
  newPassword: [{ required: true, message: '请输入新密码', trigger: 'blur' }, { min: 6, max: 20, message: '密码需要 6–20 个字符', trigger: 'blur' }],
  confirmPassword: [{ required: true, message: '请确认新密码', trigger: 'blur' }, { validator: (_, value, done) => value === form.newPassword ? done() : done(new Error('两次输入的密码不一致')), trigger: 'blur' }]
}
async function changePassword() {
  if (saving.value || !await formRef.value.validate().catch(() => false)) return
  saving.value = true; saved.value = false
  try { await userApi.updatePassword(form.oldPassword, form.newPassword); formRef.value.resetFields(); saved.value = true } catch { /* interceptor shows errors */ }
  finally { saving.value = false }
}
</script>
<style scoped>
.settings-inner { max-width: 740px; margin: 0 auto; }.settings-section { margin-top: 28px; }.settings-section h2 { font-size: 11px; font-weight: 500; color: var(--muted); margin: 0 0 10px 4px; letter-spacing: 1px; }.profile-row { display: flex; align-items: center; gap: 15px; padding: 24px; }.profile-avatar { display: grid; place-items: center; height: 45px; width: 45px; border-radius: 50%; background: #e8ecdf; color: #7f8a66; font-size: 19px; }.profile-row strong { font-size: 15px; font-weight: 500; }.profile-row p { margin-top: 5px; font-size: 11px; color: var(--muted); }.account-badge { margin-left: auto; font-size: 10px; color: #7f9571; background: #f0f4ea; border-radius: 5px; padding: 5px 8px; }.setting-row { min-height: 51px; display: flex; align-items: center; justify-content: space-between; gap: 20px; padding: 14px 24px; font-size: 12px; }.setting-row + .setting-row,.profile-row + .setting-row { border-top: 1px solid var(--line); }.setting-row > span:first-child { color: #777c6e; }.setting-row strong { font-weight: 400; overflow-wrap: anywhere; }.setting-row p { font-size: 11px; color: var(--muted); margin-top: 7px; }.setting-row .el-icon { font-size: 19px; color: #a8aa9d; }.password-panel > .setting-row { padding-block: 20px; }.password-form { border-top: 1px solid var(--line); padding: 22px 24px; }.password-form :deep(.el-form-item__label) { font-size: 11px; color: #85897c; }.new-password-row { display: grid; grid-template-columns: 1fr 1fr; gap: 20px; }.password-footer { display: flex; justify-content: flex-end; align-items: center; gap: 15px; }.password-footer .el-button { font-size: 12px; }.saved { color: var(--green); font-size: 11px; display: inline-flex; gap: 5px; align-items: center; }.about-note { color: #a3a496; font-size: 10px; margin: 12px 4px; line-height: 1.7; }.version { color: #979b8b; }
@media (max-width: 700px) { .new-password-row { grid-template-columns: 1fr; gap: 0; } }
</style>
