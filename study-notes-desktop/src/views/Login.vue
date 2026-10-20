<template>
  <main class="auth-page">
    <section class="auth-story" aria-label="学习记事本介绍">
      <div class="auth-wordmark"><el-icon><Notebook /></el-icon><span>拾日 <small>学习记事本</small></span></div>
      <div class="story-content"><span class="eyebrow">A LITTLE, EVERY DAY</span><h1>把每一天，<br>留成自己的积累。</h1><p>一本日记，一份清单。<br>为学习留一点空间，也为自己留一点时间。</p>
        <div class="paper-illustration" aria-hidden="true"><div class="paper-tab"></div><div class="paper-top"><span>今日一页</span><span>✦</span></div><div class="paper-rule wide"></div><div class="paper-rule"></div><div class="paper-rule short"></div><div class="paper-check"><span>✓</span> 记下今天的小小收获</div><div class="paper-check muted"><span></span> 给明天留一个小目标</div></div>
      </div>
      <p class="story-footer">记录一点，积累一点。</p>
    </section>
    <section class="auth-form-area">
      <div class="auth-form">
        <span class="eyebrow">你的个人学习空间</span><h2>{{ activeTab === 'login' ? '欢迎回来' : '从今天开始' }}</h2><p class="auth-description">{{ activeTab === 'login' ? '登录后，继续昨天的积累。' : '创建账号，收好每一天的收获。' }}</p>
        <div class="auth-tabs" role="group" aria-label="登录或注册"><button :class="{ active: activeTab === 'login' }" :disabled="loading" @click="activeTab = 'login'">登录</button><button :class="{ active: activeTab === 'register' }" :disabled="loading" @click="activeTab = 'register'">注册</button></div>
        <el-form v-if="activeTab === 'login'" ref="loginFormRef" :model="loginForm" :rules="loginRules" label-position="top" @submit.prevent="handleLogin">
          <el-form-item label="用户名" prop="username"><el-input v-model="loginForm.username" placeholder="输入你的用户名" autocomplete="username" size="large" /></el-form-item>
          <el-form-item label="密码" prop="password"><el-input v-model="loginForm.password" type="password" placeholder="输入密码" autocomplete="current-password" show-password size="large" /></el-form-item>
          <p class="remember-note"><el-icon><Lock /></el-icon>在这台设备上保留登录状态</p><el-button native-type="submit" type="primary" :loading="loading" class="auth-submit" size="large">进入我的空间 <el-icon><Right /></el-icon></el-button>
        </el-form>
        <el-form v-else ref="registerFormRef" :model="registerForm" :rules="registerRules" label-position="top" @submit.prevent="handleRegister">
          <el-form-item label="用户名" prop="username"><el-input v-model="registerForm.username" placeholder="3–20 个字符" autocomplete="username" size="large" /></el-form-item>
          <el-form-item label="昵称" prop="nickname"><el-input v-model="registerForm.nickname" placeholder="希望怎么称呼你（可选）" size="large" maxlength="50" /></el-form-item>
          <el-form-item label="密码" prop="password"><el-input v-model="registerForm.password" type="password" placeholder="6–20 个字符" show-password autocomplete="new-password" size="large" /></el-form-item>
          <el-form-item label="确认密码" prop="confirmPassword"><el-input v-model="registerForm.confirmPassword" type="password" placeholder="再次输入密码" show-password autocomplete="new-password" size="large" /></el-form-item>
          <el-button native-type="submit" type="primary" :loading="loading" class="auth-submit" size="large">创建我的空间 <el-icon><Right /></el-icon></el-button>
        </el-form>
        <p class="auth-footnote">慢慢来，每一小步都算数。</p>
      </div>
    </section>
  </main>
</template>
<script setup>
import { ref, reactive } from 'vue'
import { useRouter } from 'vue-router'
import { ElMessage } from 'element-plus'
import { userApi } from '@/api/user'
import { useUserStore } from '@/store/user'
const router = useRouter()
const userStore = useUserStore()
const activeTab = ref('login')
const loading = ref(false)
const loginFormRef = ref(null)
const registerFormRef = ref(null)
const loginForm = reactive({ username: '', password: '' })
const registerForm = reactive({ username: '', password: '', confirmPassword: '', nickname: '' })
const loginRules = { username: [{ required: true, message: '请输入用户名', trigger: 'blur' }], password: [{ required: true, message: '请输入密码', trigger: 'blur' }] }
const registerRules = {
  username: [{ required: true, message: '请输入用户名', trigger: 'blur' }, { min: 3, max: 20, message: '用户名需要 3–20 个字符', trigger: 'blur' }],
  password: [{ required: true, message: '请输入密码', trigger: 'blur' }, { min: 6, max: 20, message: '密码需要 6–20 个字符', trigger: 'blur' }],
  confirmPassword: [{ required: true, message: '请再次输入密码', trigger: 'blur' }, { validator: (_, value, done) => value === registerForm.password ? done() : done(new Error('两次输入的密码不一致')), trigger: 'blur' }]
}
async function handleLogin() {
  if (loading.value || !await loginFormRef.value.validate().catch(() => false)) return
  loading.value = true
  try { const data = await userApi.login(loginForm); userStore.setUser(data); await router.replace('/home') } catch { /* request handles message */ }
  finally { loading.value = false }
}
async function handleRegister() {
  if (loading.value || !await registerFormRef.value.validate().catch(() => false)) return
  loading.value = true
  try { const data = await userApi.register(registerForm); userStore.setUser(data); ElMessage.success('你的学习空间已准备好'); await router.replace('/home') } catch { /* request handles message */ }
  finally { loading.value = false }
}
</script>
<style scoped>
.auth-page { height: 100%; display: grid; grid-template-columns: 1fr 1fr; overflow: auto; background: #fdfcf9; }
.auth-story { min-height: 100%; background: #f1efe6; padding: 40px 52px 28px; display: flex; flex-direction: column; border-right: 1px solid #e8e4d9; }
.auth-wordmark { display: flex; align-items: center; gap: 10px; color: #857044; font-size: 21px; }.auth-wordmark > span { color: #44483c; font-size: 17px; font-weight: 600; letter-spacing: 2px; }.auth-wordmark small { font-size: 10px; font-weight: 400; letter-spacing: 1px; color: #979487; margin-left: 10px; }
.story-content { margin: auto 0; padding: 46px 0; }.story-content .eyebrow { color: #a2977f; font-size: 10px; }.story-content h1 { font-size: 35px; font-weight: 500; line-height: 1.65; letter-spacing: -.7px; }.story-content > p { color: #969486; font-size: 12px; line-height: 2; margin-top: 18px; }
.paper-illustration { position: relative; margin-top: 40px; padding: 25px 27px; width: min(100%, 310px); border-radius: 5px 12px 12px 5px; background: #fdfbf4; border: 1px solid #e7dfcb; box-shadow: 0 8px 30px #6a572008; transform: rotate(-3deg); }.paper-tab { position: absolute; top: -10px; left: 28px; width: 22px; height: 30px; background: #d7be83; opacity: .65; }.paper-top { display: flex; justify-content: space-between; color: #8d805d; font-size: 12px; margin: 4px 0 22px; }.paper-rule { height: 1px; background: #e8e4d5; margin: 15px 0; width: 85%; }.paper-rule.wide { width: 100%; }.paper-rule.short { width: 58%; }.paper-check { display: flex; align-items: center; gap: 9px; margin-top: 17px; font-size: 10px; color: #92927d; }.paper-check > span { border: 1px solid #b9c5ac; border-radius: 50%; width: 14px; height: 14px; text-align: center; line-height: 13px; color: #849374; }.paper-check.muted { opacity: .5; }.story-footer { color: #aba694; font-size: 10px; letter-spacing: 2px; }
.auth-form-area { display: flex; align-items: center; justify-content: center; padding: 40px; }.auth-form { width: 100%; max-width: 330px; }.auth-form .eyebrow { font-size: 10px; }.auth-form h2 { font-size: 29px; font-weight: 600; letter-spacing: -.5px; }.auth-description { margin-top: 12px; color: var(--muted); font-size: 12px; }
.auth-tabs { display: flex; background: #f0efe9; padding: 3px; border-radius: 8px; margin: 28px 0 25px; }.auth-tabs button { flex: 1; padding: 8px; border-radius: 6px; border: 0; background: transparent; color: #96978c; font-size: 12px; }.auth-tabs .active { color: #69644f; background: #fffefa; box-shadow: 0 1px 4px #5e513212; }
.auth-form :deep(.el-form-item__label) { font-size: 12px; color: #74766b; margin-bottom: 6px; }.auth-form :deep(.el-input__wrapper) { background: #fffefa; box-shadow: 0 0 0 1px #e3e1d7 inset; }.auth-form :deep(.el-input__wrapper.is-focus) { box-shadow: 0 0 0 1px var(--accent) inset; }.auth-form :deep(.el-form-item) { margin-bottom: 20px; }
.remember-note { display: flex; align-items: center; gap: 6px; font-size: 10px; color: #a1a191; margin: 3px 0 24px; }.auth-submit { width: 100%; font-size: 12px; }.auth-submit .el-icon { margin-left: 10px; }.auth-footnote { margin-top: 28px; text-align: center; font-size: 10px; color: #b2b0a4; }
@media (max-width: 900px) { .auth-story { padding: 32px; }.story-content h1 { font-size: 29px; } }
@media (max-width: 650px) { .auth-page { grid-template-columns: 1fr; }.auth-story { display: none; }.auth-form-area { padding: 30px; } }
</style>
