// Creates synthetic manual-test inputs only. Never launches a process or opens UI.
const fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict')
const { loadCandidate } = require('./m1-candidate-input.cjs')
const { root, artifacts, sha } = require('./m1-build-gate.cjs')
const { makeCorpus } = require('./m1-fixtures.cjs')
const { createDataCoordinator } = require('../electron/data-coordinator')
const { backupPersonal } = require('../electron/backup')
const { loadBackupInput } = require('../electron/restore-input')
function fixture(restored) {
  const pair = makeCorpus({ scale: 'empty', seed: 717 }), today = '2026-10-18', timestamp = today + 'T04:00:00.000Z'
  pair.notes.settings.nickname = restored ? '隔离验收·已恢复' : '隔离验收·未恢复'
  pair.notes.diaries = [{ id: 1, diaryDate: today, title: restored ? '隔离验收·备份样本' : '隔离验收·启动样本', content: restored ? '仅供测试：备份里的中文与 emoji 🌱。' : '仅供测试：当前启动资料，不是真实记录。', summary: '仅合成验收资料', createTime: timestamp, updateTime: timestamp }]
  pair.notes.todos = [{ id: 1, content: restored ? '备份中的合成待办' : '恢复前合成待办', status: restored ? 1 : 0, dueDate: null, plannedDate: null, priority: 2, deadlineOrigin: 'user', createTime: timestamp, updateTime: timestamp }]
  pair.notes.nextIds = { diary: 2, todo: 2 }; pair.notes.checkins = restored ? [today] : []
  const task = makeCorpus({ scale: 'small', seed: 717 }).learning.tasks[1]
  pair.learning.tasks = [{ ...task, id: 'native-manual-task-1', title: restored ? '备份中的人工计划' : '恢复前人工计划', completed: restored }]
  // No key, no model and a closed loopback endpoint: no real AI configuration.
  pair.learning.config.encryptedKey = ''; pair.learning.config.model = ''
  return pair
}
async function writePair(profile, pair) {
  await fs.mkdir(path.join(profile, 'personal/learning'), { recursive: true })
  await fs.writeFile(path.join(profile, 'personal/notes.json'), JSON.stringify(pair.notes, null, 2), { flag: 'wx' })
  await fs.writeFile(path.join(profile, 'personal/learning/learning.json'), JSON.stringify(pair.learning, null, 2), { flag: 'wx' })
}
async function main() {
  assert.equal(process.argv.length, 2)
  const selected = await loadCandidate(['--candidate', path.join(artifacts, 'm1-directory-candidate-wVT47P/report.json')])
  const directory = await fs.mkdtemp(path.join(artifacts, 'm1-native-manual-')), profile = path.join(directory, 'profile'), donor = path.join(directory, 'backup-source')
  const initial = fixture(false), restored = fixture(true)
  await writePair(profile, initial); await writePair(donor, restored)
  const coordinator = await createDataCoordinator(path.join(donor, 'personal'))
  const backup = await coordinator.perform(coordinator.session(), ({ store, learning }) => backupPersonal(store, learning))
  const checked = await loadBackupInput(backup.manifestPath)
  assert.equal(checked.notes.settings.nickname, restored.notes.settings.nickname); assert.equal(checked.notes.diaries.length, 1)
  assert.equal(checked.notes.todos.length, 1); assert.equal(checked.notes.checkins.length, 1); assert.equal(checked.learning.tasks.length, 1)
  assert.equal(checked.learning.config.encryptedKey, '')
  const executable = path.join(path.dirname(path.dirname(selected.candidate.asar.path)), '学习记事本.exe')
  const quote = value => "'" + value.replaceAll("'", "''") + "'"
  const command = 'Start-Process -FilePath ' + quote(executable) + ' -ArgumentList ' + quote('"--user-data-dir=' + profile + '"')
  const notesPath = path.join(profile, 'personal/notes.json')
  const backupHashes = Object.fromEntries(await Promise.all(Object.values(backup).map(async file => [file, sha(await fs.readFile(file))])))
  const report = { protocol: 'm1-native-manual-inputs/1', preparedAt: new Date().toISOString(), inputsValidated: true, manualAcceptancePassed: false, m1_1Passed: false, m1Passed: false, visibleStartsByAgent: 0, visibleStartsByUser: null, visibleStartLimit: 3, directory, profile, executable, command, expectedInitialNotesPath: notesPath, initialNickname: initial.notes.settings.nickname, restoredNickname: restored.notes.settings.nickname, initialDiary: initial.notes.diaries[0].title, restoredDiary: restored.notes.diaries[0].title, backup, backupHashes, candidatePath: selected.staticPath, candidateHash: sha(selected.staticBytes), asarHash: selected.candidate.asar.sha256, exeHash: selected.candidate.runtime.candidateExe.sha256, sourceHashes: selected.currentSourceHashes, preparer: { path: __filename, sha256: sha(await fs.readFile(__filename)) }, initialNotesHash: sha(await fs.readFile(notesPath)), initialLearningHash: sha(await fs.readFile(path.join(profile, 'personal/learning/learning.json'))) }
  const guide = `# 本次隔离前台验收\n\n状态：只完成合成输入准备；真实EXE/对话框/托盘尚未验收。最多启动3次，预计用2次，约5分钟。不要双击原快捷方式或正式EXE，不填写真实API Key，不点击AI连接/分析。出现安全警告、管理员请求、路径不符或真实资料就停止。\n\n## 1. 第一次启动，先确认隔离\n\n在PowerShell中粘贴下列单行（只启动本次候选）：\n\n\`\`\`powershell\n${command}\n\`\`\`\n\n打开“设置”，必须显示昵称“${report.initialNickname}”，数据文件必须为：\n\n\`\`\`text\n${notesPath}\n\`\`\`\n\n不要省略这一步。**先把这一行路径和昵称核对结果发给我；未确认前不恢复、不保存。**如果不匹配，从托盘“退出”并报告，不继续写入。\n\n## 2. 文件选择取消\n\n隔离确认后，设置 → 从备份恢复 → 选择备份。应出现Windows原生文件选择框；点击“取消”。页面仍为未恢复昵称，无恢复成功提示。\n\n## 3. 预览与实际恢复\n\n再次“选择备份”，将下面完整路径粘到文件名框并打开（不是地址栏命令，不执行任何脚本）：\n\n\`\`\`text\n${backup.manifestPath}\n\`\`\`\n\n预览应为日记1、待办1、打卡1、学习任务1。先点“取消预览”，昵称仍未恢复；再选择同一清单，勾选确认后点“恢复这份备份”。等页面自动重新打开；若有“重新打开”按钮则按提示一次，不重复恢复。恢复后昵称应为“${report.restoredNickname}”，今日日记标题“${report.restoredDiary}”，内容含中文与🌱；待办“备份中的合成待办”为已完成。设置里的数据路径应进入**本次profile下的**personal/generations/.../notes.json，这是正常代次切换，不能跳到其他根目录。\n\n## 4. 托盘与完整退出\n\n点击窗口右上角×：窗口隐藏，托盘仍有图标；双击托盘图标，窗口能回来。右键该图标 → 退出，图标应消失。不要误点其他同名正式程序的托盘；无法辨别就停止并报告。\n\n## 5. 第二次启动读回\n\n确认退出后，使用第1步同一命令再启动一次（不要改profile）。昵称、备份日记和已完成待办应保持；最后从托盘退出。此时预计共2次启动；不要为了失败反复重试，累计最多3次。\n\n## 回报\n\n请按“实际启动次数；隔离路径/昵称；选择框取消；预览取消；恢复结果；托盘隐藏/显示/退出；重启读回”逐项回报通过/失败/未测。截图只需相关区域，不要包含正式记录、API Key或个人资料。你的观察是原生交互证据；我随后会只读核对本次文件、备份原件、恢复代次及指定进程，不把这些步骤自动当作已通过。\n`
  await fs.writeFile(path.join(directory, '验收步骤.md'), guide, { flag: 'wx' })
  await loadCandidate(['--candidate', selected.staticPath])
  await fs.writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2), { flag: 'wx' })
  console.log(JSON.stringify({ reportPath: path.join(directory, 'report.json'), guidePath: path.join(directory, '验收步骤.md'), command, profile, expectedInitialNotesPath: notesPath, backup: backup.manifestPath, inputsValidated: true, acceptancePassed: false, visibleStartsByAgent: 0 }, null, 2))
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
