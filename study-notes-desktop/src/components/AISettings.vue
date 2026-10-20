<template>
  <section class="ai-settings settings-section"><h2>AI 学习助手</h2><div class="panel">
    <div class="setting-intro"><strong>按需分析，记录仍在本机</strong><p>仅在点击分析或测试连接时调用你配置的服务。分析会发送所选日记片段与待办，日常记录无需联网。</p></div>
    <p v-if="error" class="ai-error" role="alert">{{ error }}</p>
    <form class="ai-form" @submit.prevent="save">
      <label>API 基础地址<input v-model="form.baseUrl" type="url" required placeholder="https://api.deepseek.com/v1" :disabled="busy || loading || blocked"></label>
      <label>模型名称<input v-model="form.model" maxlength="200" required placeholder="填写服务商提供的模型名称" :disabled="busy || loading || blocked"></label>
      <label>API Key<input v-model="apiKey" type="password" autocomplete="new-password" :placeholder="hasKey ? '已安全保存，留空保留；输入可替换' : '粘贴你的 API Key'" :disabled="busy || loading || blocked"></label>
      <p class="key-note">密钥通过 Windows 本机保护机制保存，不会回传到页面，也不写入运行日志或清单备份。更换服务域名或端口会移除旧密钥，需为新服务重新填写。</p>
      <label v-if="hasKey" class="clear-key"><input v-model="clearKey" type="checkbox" :disabled="busy || blocked">移除已保存的密钥</label>
      <details class="advanced"><summary>高级参数</summary><div class="advanced-fields"><label>输出长度<input v-model.number="form.maxTokens" type="number" min="1024" max="32000" :disabled="busy || blocked"></label><label>温度<input v-model.number="form.temperature" type="number" min="0" max="2" step="0.1" :disabled="busy || blocked"></label><label>超时（秒）<input v-model.number="timeoutSeconds" type="number" min="15" max="300" :disabled="busy || blocked"></label></div></details>
      <div class="ai-actions"><span v-if="connectionResult" class="connection-result" role="status">{{ connectionResult }}</span><button v-if="dirty" type="button" class="secondary-button" :disabled="saving || testing || blocked" @click="resetDraft">撤销未保存配置</button><button type="button" class="secondary-button" :disabled="busy || loading || blocked || (!apiKey && !hasKey && !localEndpoint) || clearKey || !form.model.trim()" @click="test">{{ testing ? '测试中…' : '测试连接' }}</button><button class="primary-button" :disabled="busy || loading || blocked || !dirty || !form.model.trim()">{{ saving ? '保存中…' : '保存 AI 配置' }}</button></div>
    </form>
  </div><p class="quiet-note">当前适配 Chat Completions + JSON Object 接口，要求正常 stop 结束；不保证任意网关只改地址就能使用。连接测试仅检查基础 JSON，不代表完整分析通过。本机模型可填写 localhost 地址。日记删除后，当前派生引用会隐藏并在下次保存时清理；独立备份与恢复副本不会自动删除。</p></section>
</template>
<script setup>
import { computed, onMounted, onBeforeUnmount, reactive, ref } from 'vue'
import { onBeforeRouteLeave } from 'vue-router'
import { ElMessageBox, ElMessage } from 'element-plus'
import { confirmUnsaved } from '@/utils/unsaved-confirm.mjs'
import { learningApi } from '@/api/learning'
const props = defineProps({ blocked: Boolean })
const form = reactive({ baseUrl: 'https://api.deepseek.com/v1', model: '', maxTokens: 6000, temperature: 0.2 })
const timeoutSeconds = ref(90), apiKey = ref(''), hasKey = ref(false), clearKey = ref(false), loading = ref(true), saving = ref(false), testing = ref(false), active = ref(false), error = ref(''), connectionResult = ref(''), saved = ref('')
let timer
const snapshot = () => JSON.stringify({ ...form, timeoutMs: timeoutSeconds.value * 1000 })
// Failed initial reads leave defaults, not a user draft. Real edits still differ
// from this baseline; successful load/save replaces it with the stored settings.
saved.value = snapshot()
const dirty = computed(() => !loading.value && (Boolean(apiKey.value) || clearKey.value || snapshot() !== saved.value))
const busy = computed(() => saving.value || testing.value || active.value)
const editingBusy = computed(() => saving.value || testing.value)
defineExpose({ dirty, editingBusy, loading })
const localEndpoint = computed(() => { try { return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(form.baseUrl).hostname) } catch { return false } })
function apply(value) { const { baseUrl, model, maxTokens, temperature, timeoutMs, hasKey: configured } = value.config; Object.assign(form, { baseUrl, model, maxTokens, temperature }); timeoutSeconds.value = timeoutMs / 1000; hasKey.value = configured; active.value = Boolean(value.active); saved.value = snapshot() }
async function load() { try { apply(await learningApi.getState(undefined, { silent: true })) } catch (e) { error.value = e.message } finally { loading.value = false } }
async function persist() { const value = await learningApi.saveConfig({ ...form, timeoutMs: timeoutSeconds.value * 1000, apiKey: apiKey.value, clearKey: clearKey.value }); apply(value); apiKey.value = ''; clearKey.value = false }
async function save() { if (busy.value || props.blocked) return; saving.value = true; error.value = ''; connectionResult.value = ''; try { await persist(); ElMessage.success('AI 配置已保存') } catch (e) { error.value = e.message } finally { saving.value = false } }
async function test() { if (busy.value || props.blocked) return; testing.value = true; error.value = ''; connectionResult.value = ''; try { await persist(); await learningApi.testConnection(); connectionResult.value = '连接正常，JSON 输出校验通过' } catch (e) { error.value = e.message } finally { testing.value = false } }
function resetDraft() { if (editingBusy.value || props.blocked) return; const value = JSON.parse(saved.value); const { timeoutMs, ...config } = value; Object.assign(form, config); timeoutSeconds.value = timeoutMs / 1000; apiKey.value = ''; clearKey.value = false; connectionResult.value = '' }
function beforeUnload(event) { if (dirty.value) { event.preventDefault(); event.returnValue = '' } }
onBeforeRouteLeave(async () => { if (!dirty.value) return true; try { await confirmUnsaved(ElMessageBox.confirm, 'AI 配置尚未保存，离开会放弃输入。', '保留这次修改？', { confirmButtonText: '放弃修改', cancelButtonText: '继续编辑' }); return true } catch { return false } })
onMounted(() => { load(); window.addEventListener('beforeunload', beforeUnload); timer = setInterval(async () => { if (active.value) { try { active.value = Boolean((await learningApi.getState()).active) } catch {} } }, 1500) })
onBeforeUnmount(() => { clearInterval(timer); window.removeEventListener('beforeunload', beforeUnload) })
</script>
<style scoped>
.settings-section { margin-top: 28px; }.settings-section > h2 { font-size: 12px; font-weight: 500; color: var(--muted); margin: 0 0 10px 4px; }.setting-intro { padding: 22px 24px; border-bottom: 1px solid var(--line); }.setting-intro strong { font-size: 13px; font-weight: 500; }.setting-intro p,.quiet-note { font-size: 12px; color: var(--muted); line-height: 1.8; margin-top: 9px; }.ai-form { padding: 22px 24px; }.ai-form > label { display: block; font-size: 12px; color: #686c60; margin-bottom: 18px; }.ai-form input:not([type=checkbox]) { display: block; width: 100%; min-width: 0; margin-top: 9px; padding: 10px 12px; border: 1px solid var(--line); border-radius: 8px; color: var(--text); background: #fcfbf7; }.key-note { font-size: 11px; color: var(--muted); line-height: 1.8; margin-top: -5px; }.ai-form .clear-key { display: flex; align-items: center; gap: 7px; margin: 15px 0; }.clear-key input { accent-color: var(--accent); }.advanced { margin-top: 20px; font-size: 12px; color: #8b7541; }.advanced summary { cursor: pointer; }.advanced-fields { display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 15px; margin-top: 16px; }.advanced-fields label { min-width: 0; font-size: 11px; color: var(--muted); }.ai-actions { display: flex; justify-content: flex-end; align-items: center; flex-wrap: wrap; gap: 11px; margin-top: 23px; }.connection-result { font-size: 11px; color: var(--green); flex: 1; line-height: 1.8; }.ai-error { color: #a27451; font-size: 12px; line-height: 1.8; padding: 15px 24px 0; }.quiet-note { margin-inline: 4px; }
</style>
