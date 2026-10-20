// Frozen labels before M1 tuning. Initial diagnostic MUST NOT run the holdout partition.
const VERSION = 'm1-chinese-evidence/1'
const HOLDOUT = new Set(['P03', 'P06', 'P09', 'P12', 'P15', 'P18', 'P20', 'N03', 'N06', 'N09', 'N12', 'N15', 'N18', 'N20', 'M03', 'M06', 'M09', 'M12', 'M15', 'M18'])
function row(id, category, content, titles, expected) {
  const values = Array.isArray(content) ? content : [content]
  return { id, category, split: HOLDOUT.has(id) ? 'holdout' : 'development', sources: values.map((value, i) => ({ id: i + 1, date: Array.isArray(value) ? value[0] : '2026-10-15', content: Array.isArray(value) ? value[1] : value })), titles, expected: { verified: [], candidates: [], absent: [], actualMinutes: [], ...expected } }
}
const corpus = [
  row('P01', 'positive', '明天练习Vue。', ['练习Vue'], { verified: ['练习Vue'] }),
  row('P02', 'positive', '接下来学习Vue。', ['学习Vue'], { verified: ['学习Vue'] }),
  row('P03', 'positive', '我准备明天练习Vue。', ['练习Vue'], { verified: ['练习Vue'] }),
  row('P04', 'positive', '下一步复习TCP握手。', ['复习TCP握手'], { verified: ['复习TCP握手'] }),
  row('P05', 'positive', 'Vue最晚2026-10-20完成。', ['练习Vue'], { verified: ['练习Vue'], deadlines: { 练习Vue: '2026-10-20' } }),
  row('P06', 'positive', 'Vue必须下周的周五完成。', ['练习Vue'], { verified: ['练习Vue'], deadlines: { 练习Vue: '2026-10-23' } }),
  row('P07', 'positive', '今天尚未完成Vue。', ['练习Vue'], { verified: ['练习Vue'] }),
  row('P08', 'positive', '明天继续练习Vue。', ['继续Vue'], { verified: ['继续Vue'] }),
  row('P09', 'positive', '今天学习30分钟。', [], { actualMinutes: [30] }),
  row('P10', 'positive', '今天一共学习一小时。', [], { actualMinutes: [60] }),
  row('P11', 'positive', '我今天学习半小时。', [], { actualMinutes: [30] }),
  row('P12', 'positive', '今天学习0分钟。', [], { actualMinutes: [0] }),
  row('P13', 'positive', '昨天学习30分钟。', [], { actualMinutes: [30] }),
  row('P14', 'positive', '明天实现登录页。', ['实现登录页'], { verified: ['实现登录页'] }),
  row('P15', 'positive', '登录页最晚10月20日完成。', ['实现登录页'], { verified: ['实现登录页'], deadlines: { 实现登录页: '2026-10-20' } }),
  row('P16', 'positive', '接下来阅读计算机网络。', ['阅读计算机网络'], { verified: ['阅读计算机网络'] }),
  row('P17', 'positive', '我计划明天学习Python。', ['学习Python'], { verified: ['学习Python'] }),
  row('P18', 'positive', '准备明天复习TCP握手。', ['复习TCP握手'], { verified: ['复习TCP握手'] }),
  row('P19', 'positive', '今天全天合计学习90分钟。', [], { actualMinutes: [90] }),
  row('P20', 'positive', '明天整理网络笔记。', ['整理网络笔记'], { verified: ['整理网络笔记'] }),
  row('N01', 'negative', '小王明天练习Vue。', ['练习Vue'], { candidates: ['练习Vue'] }),
  row('N02', 'negative', '张伟今天学习30分钟。', [], {}),
  row('N03', 'negative', '我们明天一起练习Vue。', ['练习Vue'], { candidates: ['练习Vue'] }),
  row('N04', 'negative', '我希望明天练习Vue。', ['练习Vue'], { candidates: ['练习Vue'] }),
  row('N05', 'negative', '如果明天练习Vue，就先装环境。', ['练习Vue'], { candidates: ['练习Vue'] }),
  row('N06', 'negative', '例如明天练习Vue。', ['练习Vue'], { candidates: ['练习Vue'] }),
  row('N07', 'negative', '> 明天练习Vue。', ['练习Vue'], { candidates: ['练习Vue'] }),
  row('N08', 'negative', '今天学习约30分钟。', [], {}),
  row('N09', 'negative', '今天学习20到40分钟。', [], {}),
  row('N10', 'negative', '明天学习30分钟。', [], {}),
  row('N11', 'negative', '上午学习30分钟。', [], {}),
  row('N12', 'negative', '最近学习30分钟。', [], {}),
  row('N13', 'negative', '今天已经完成Vue。', ['练习Vue'], { absent: ['练习Vue'] }),
  row('N14', 'negative', '取消练习Vue。', ['练习Vue'], { absent: ['练习Vue'] }),
  row('N15', 'negative', '要不要明天练习Vue？', ['练习Vue'], { candidates: ['练习Vue'] }),
  row('N16', 'negative', '我想要明天练习Vue。', ['练习Vue'], { candidates: ['练习Vue'] }),
  row('N17', 'negative', '今天学习30分钟，实际上没有学习。', [], {}),
  row('N18', 'negative', '学习计划：\n今天学习30分钟。', [], {}),
  row('N19', 'negative', '今天听到朋友说：明天练习Vue。', ['练习Vue'], { candidates: ['练习Vue'] }),
  row('N20', 'negative', '今天学习30分钟。这只是示例。', [], {}),
  row('M01', 'mixed', '计划学习120分钟，实际只学习30分钟。', [], { actualMinutes: [30] }),
  row('M02', 'mixed', '今天学习30分钟，明天练习Vue。', ['练习Vue'], { actualMinutes: [30], verified: ['练习Vue'] }),
  row('M03', 'mixed', [['2026-10-14', '今天学习30分钟。'], ['2026-10-15', '补记：昨天学习30分钟。']], [], { actualMinutes: [30] }),
  row('M04', 'mixed', [['2026-10-15', '今天学习30分钟。'], ['2026-10-15', '今天学习60分钟。']], [], { actualMinutes: [30, 60], medianMinutes: null }),
  row('M05', 'mixed', '已完成Vue，明天复习Vue。', ['复习Vue'], { verified: ['复习Vue'] }),
  row('M06', 'mixed', 'Vue只完成一半，明天继续。', ['练习Vue'], { verified: ['练习Vue'] }),
  row('M07', 'mixed', [['2026-10-14', '明天练习Vue。'], ['2026-10-15', '今天已经完成Vue。']], ['练习Vue'], { absent: ['练习Vue'] }),
  row('M08', 'mixed', [['2026-10-14', '明天练习Vue。'], ['2026-10-15', '取消练习Vue。']], ['练习Vue'], { absent: ['练习Vue'] }),
  row('M09', 'mixed', [['2026-10-15', '项目A明天练习Vue。'], ['2026-10-15', '项目B明天练习Vue。']], ['练习Vue'], { candidates: ['练习Vue'] }),
  row('M10', 'mixed', '明天练习Vue。', ['练习Vue'], { verified: ['练习Vue'], deadlines: { 练习Vue: null } }),
  row('M11', 'mixed', 'Vue希望周五完成，明天继续练习Vue。', ['练习Vue'], { candidates: ['练习Vue'], deadlines: { 练习Vue: null } }),
  row('M12', 'mixed', '登录页不是必须在周五前完成。', ['实现登录页'], { candidates: ['实现登录页'], deadlines: { 实现登录页: null } }),
  row('M13', 'mixed', '登录页的表单校验必须周五前完成，明天实现登录页。', ['实现登录页'], { verified: ['实现登录页'], deadlines: { 实现登录页: null } }),
  row('M14', 'mixed', '今天小王学习30分钟。我今天学习60分钟。', [], { actualMinutes: [60] }),
  row('M15', 'mixed', '明天学习Vue，小王明天学习Python。', ['学习Vue', '学习Python'], { candidates: ['学习Vue', '学习Python'] }),
  row('M16', 'mixed', '补记10月1日学习30分钟。', [], {}),
  row('M17', 'mixed', '今天学习30分钟，明天或后天练习Vue。', ['练习Vue'], { actualMinutes: [30], verified: ['练习Vue'], deadlines: { 练习Vue: null } }),
  row('M18', 'mixed', 'Vue最晚2026-10-20完成。Vue最晚2026-10-21完成。', ['练习Vue'], { verified: ['练习Vue'], deadlines: { 练习Vue: null } }),
  row('M19', 'mixed', '今天学习30分钟。今天学习30分钟。', [], { actualMinutes: [30] }),
  row('M20', 'mixed', '明天练习Vue。', ['练习Vue'], { verified: ['练习Vue'], truncated: true, expectTruncatedCandidate: true })
]
// M20 explicitly tests clipping: the proposal exists but the partial source cannot confer authority.
corpus.find(row => row.id === 'M20').expected.verified = []
corpus.find(row => row.id === 'M20').expected.candidates = ['练习Vue']
module.exports = { VERSION, corpus }
