'use strict'
// Synthetic faults only. No test substitutes for a signed-off product result.
const { test } = require('node:test')
const fs = require('node:fs'), path = require('node:path'), assert = require('node:assert/strict')
const { randomUUID } = require('node:crypto')
const coordinator = require('./m1-entry-coordinator.cjs')
const {spawnSync} = require('node:child_process')
const { acquireGroup, coordinated, checkTail } = coordinator
const policy = require('./test-artifact-policy.cjs')
const { cleanEnvironment } = require('../electron/restore-process')
fs.mkdirSync(policy.ARTIFACTS, { recursive: true })
policy.stable(policy.ARTIFACTS, true)
const lock = d => path.join(d, '.test-storage.lock')
const exists = d => { try { fs.lstatSync(d); return true } catch (err) { if (err.code === 'ENOENT') return false; throw err } }
const obj = file => JSON.parse(fs.readFileSync(file))
const admit = ({ round }) => round
function sameByteReplacement(file) {
  const b = fs.readFileSync(file)
  const id = policy.stable(file)
  fs.renameSync(file, file + '.displaced')
  fs.writeFileSync(file, b, { flag: 'wx' })
  assert.notDeepEqual(policy.stable(file), id)
}
function isolated(name, fn) {
  test(name, async () => {
    const base = fs.mkdtempSync(path.join(policy.ARTIFACTS,'lock-selftest-'))
    const identity = policy.stable(base, true)
    const outer = path.join(base,'outer'), legacy = path.join(base,'legacy'), inner = path.join(outer,'nested')
    const roots = [outer, legacy, inner]
    for (const d of roots) fs.mkdirSync(d)
    const options = { outer, legacy, inner, stageRoot: base, policy, authorize: admit, verifyExit: admit }
    await fn({ base, roots, outer, legacy, inner, options })
    // Only completed isolated cases. A failed assertion deliberately preserves the fixture.
    const seal = policy.snapshot(base)
    assert.deepEqual(seal.directories[''], identity)
    assert.ok(Object.values(seal.files).reduce((n,f)=>n+f.bytes,0) < 32768)
    for (const name of Object.keys(seal.files)) {
      assert.match(path.basename(name),/^(?:(?:owner|report)\.json|probe\.cjs|\.test-storage\.lock|\.m1-implementation-[a-f0-9-]+\.pending|\d+-[a-f0-9-]+\.json)(?:\.displaced)?$/)
    }
    policy.removeSealed(base,seal)
  })
}
function workload(inner, state, fault) {
  return async (capacity,register,round) => {
    state.started = true
    const dir = fs.mkdtempSync(path.join(inner,'retention-selftest-'))
    state.file = path.join(dir,'report.json')
    const tracker = policy.createTracker(dir,inner)
    register(tracker)
    if (fault==='live') {
      const row = {version:1,token:tracker.config.token,pid:process.pid,path:path.join(inner,'test-fixture-abc123')}
      policy.atomicJSON(path.join(tracker.directory,'owners',process.pid+'-'+randomUUID()+'.json'),row)
    }
    const ok = fault!=='failed'
    const report = { protocol:'forgenote-coordination-isolated-fixture/1', round, completed:true, passed:ok,
      implementationRegressionPassed:ok, retention:{completed:true,passed:fault!=='cleanup'} }
    const pending={...report,passed:false,implementationRegressionPassed:false,lifecyclePending:true,testPassedBeforeLifecycle:ok}
    if (fault==='bad-public') pending.round='unrelated'
    policy.atomicJSON(state.file,pending)
    if (fault==='throw') throw Error('executor did not join')
    return report
  }
}
for (const index of [0,1,2]) isolated('conflict before work, rollback only owned prefix '+index,async ({roots,inner,options})=>{
  const release=policy.acquire(roots[index])
  const held=policy.snapshot(roots[index])
  const state={}
  await assert.rejects(coordinated(options,workload(inner,state)),{code:'EEXIST'})
  assert.equal(state.started,undefined)
  assert.deepEqual(roots.map(d=>exists(lock(d))),roots.map((_,i)=>index===i))
  assert.deepEqual(policy.snapshot(roots[index]),held)
  release()
})
for(const index of [1,2,3])isolated('sync failure acquiring lock '+index+' rolls back only verified files',async ({roots,options,inner})=>{
  let calls=0
  const io={...fs,fsyncSync(fd){if(++calls===index)throw Error('lock sync refused');fs.fsyncSync(fd)}}
  const state={}
  await assert.rejects(coordinated({...options,io},workload(inner,state)),/lock sync refused/)
  assert.ok(!state.started)
  assert.ok(roots.every(dir=>!exists(lock(dir))))
})
isolated('unconfirmed lock identity on sync failure is never reclaimed',({roots,outer})=>{
  const io={...fs,fsyncSync(fd){sameByteReplacement(lock(outer));throw Error('sync failed')}}
  assert.throws(()=>acquireGroup(roots,io),/rollback failed/)
  assert.ok(exists(lock(outer))&&exists(lock(outer)+'.displaced'))
})
isolated('stale token is never reclaimed',({roots,legacy})=>{
  fs.writeFileSync(lock(legacy),JSON.stringify({pid:2147483647,token:randomUUID()}),{flag:'wx'})
  const before=policy.snapshot(legacy)
  assert.throws(()=>acquireGroup(roots),{code:'EEXIST'})
  assert.deepEqual(policy.snapshot(legacy),before)
})
isolated('identical lock bytes, different identity, no partial release',({roots,outer})=>{
  const held=acquireGroup(roots)
  sameByteReplacement(lock(outer))
  assert.throws(held.release,/File replaced/)
  assert.ok(roots.every(d=>exists(lock(d))))
  assert.throws(held.release,/already attempted/)
})
isolated('changed token is refused before releasing any lock',({roots,legacy})=>{
  const held=acquireGroup(roots)
  const b=fs.readFileSync(lock(legacy));b[11]^=1;fs.writeFileSync(lock(legacy),b)
  assert.throws(held.release,/mismatch/)
  assert.ok(roots.every(d=>exists(lock(d))))
})
isolated('only a strict ancestor outside every reader can stage',async ({inner,outer,options})=>{
  const state={}
  for(const stageRoot of [inner,outer,options.legacy])await assert.rejects(coordinated({...options,stageRoot},workload(inner,state)),/inside an artifact tree/)
  assert.ok(!state.started)
})
isolated('wrong root and 6 GiB plus 1 byte never enter the executor',async ({roots,inner,outer,options})=>{
  const state={}
  for(const wrong of [true,false]){
    const measurement=policy.preflight(outer)
    measurement.directory=wrong?inner:outer
    measurement.usedBytes=measurement.measured.bytes=6*2**30+1
    const fake={...policy,preflight:()=>measurement}
    await assert.rejects(coordinated({...options,policy:fake},workload(inner,state)),wrong?/Wrong accounting root/:/Admission denied/)
    assert.ok(!state.started)
    assert.ok(!roots.some(d=>exists(lock(d))))
  }
})
isolated('missing round binding rejects before work',async({roots,inner,options})=>{
  const state={}
  await assert.rejects(coordinated({...options,authorize:()=>randomUUID()},workload(inner,state)),/current admission/)
  assert.ok(!state.started && !roots.some(d=>exists(lock(d))))
})
test('terminal byte is charged against both limits and the physical reserve',()=>{
  const limits=policy.LIMITS, b=8192
  const p={limits,before:6*2**30,total:limits.totalBytes-b,run:limits.runBytes-b,free:limits.reserveBytes+b,bytes:b,staged:false}
  checkTail(p)
  assert.throws(()=>checkTail({...p,lockBytes:1}),/Run tail/)
  checkTail({...p,free:limits.reserveBytes,staged:true})
  assert.throws(()=>checkTail({...p,free:p.free-1}),/free reserve/)
  assert.throws(()=>checkTail({...p,run:p.run+1}),/Run tail/)
  assert.throws(()=>checkTail({...p,before:p.before-1}),/Run tail/)
  assert.throws(()=>checkTail({...p,total:p.total+1,before:p.before+1}),/Whole-tree/)
  assert.throws(()=>checkTail({...p,free:NaN}),/Unknown tail/)
})
const faults={
  'live':/Creator active/,'cleanup':/Cleanup unverified/,'exit':/Exit unverified/,'throw':/did not join/,
  'bad-public':/length|mismatch/,'write':/fault-write/,'sync':/fault-sync/,'read':/fault-read/,
  'inner-release':/inner-release/,'legacy-release':/legacy-release/,'outer-release':/outer-release/,
  'silent-unlink':/Own lock remains/,'stage-swap':/File replaced/,'public-swap':/File replaced/,
  'tail':/Tail violates/,'rename':/fault-rename/,'reader':/Draft not isolated/,'owner-swap':/File replaced/
}
for(const [failure,pattern] of Object.entries(faults))isolated('no public success after '+failure,async({options,roots,outer,inner,legacy})=>{
  const state={}
  const targets={'outer-release':outer,'inner-release':inner,'legacy-release':legacy}
  let staged,fdNumber
  const io={...fs,
    openSync(file,flags,...rest){
      const fd=fs.openSync(file,flags,...rest)
      if (file.endsWith('.pending')){staged=file;fdNumber=fd}
      return fd
    },
    writeFileSync(fd,...rest){if(staged&&fd===fdNumber&&failure==='write')throw Error('fault-write');return fs.writeFileSync(fd,...rest)},
    fsyncSync(fd){if(staged&&fd===fdNumber&&failure==='sync')throw Error('fault-sync');fs.fsyncSync(fd)},
    readFileSync(fd,...rest){if(staged&&fd===fdNumber&&failure==='read')throw Error('fault-read');return fs.readFileSync(fd,...rest)},
    unlinkSync(file){
      if(targets[failure]&&file===lock(targets[failure]))throw Error(failure)
      if(failure==='silent-unlink'&&file===lock(outer))return
      fs.unlinkSync(file)
      if(file===lock(outer)){
        if(failure==='stage-swap')sameByteReplacement(staged)
        if(failure==='public-swap')sameByteReplacement(state.file)
      }
    },
    renameSync(from,to){if(failure==='rename')throw Error('fault-rename');fs.renameSync(from,to)}
  }
  const fakePolicy={...policy,currentRunUsage(t){const real=policy.currentRunUsage(t);if(staged&&failure==='tail')real.freeBytes=policy.LIMITS.reserveBytes-1;return real}}
  const verifyDraft=({round,reportPath})=>{
    if(failure==='reader')return randomUUID()
    if(failure==='owner-swap')sameByteReplacement(path.join(path.dirname(reportPath),'retention/owner.json'))
    return round
  }
  await assert.rejects(coordinated({...options,io,policy:fakePolicy,verifyDraft,verifyExit:failure==='exit'?()=>undefined:admit},workload(inner,state,failure)),pattern)
  const visible=obj(state.file)
  assert.deepEqual([visible.passed,visible.implementationRegressionPassed],[false,false])
  if (targets[failure])assert.ok(exists(lock(targets[failure])))
  if (['live','exit','throw','cleanup'].includes(failure))assert.ok(roots.every(d=>exists(lock(d))))
  if (['rename','stage-swap','public-swap'].includes(failure))assert.ok(!roots.some(d=>exists(lock(d))))
})
isolated('an exit receipt for another round cannot publish success', async({options,inner,roots})=>{
  const state={}
  await assert.rejects(coordinated({...options,verifyExit:()=>randomUUID()},workload(inner,state)),/Exit unverified/)
  assert.equal(obj(state.file).passed,false)
  assert.ok(roots.every(d=>exists(lock(d))))
})
isolated('ordinary negative result remains negative with its locks returned',async({roots,inner,options})=>{
  const state={}
  const result=await coordinated(options,workload(inner,state,'failed'))
  assert.equal(result.passed,false)
  assert.deepEqual(obj(state.file),result)
  assert.ok(!roots.some(d=>exists(lock(d))))
})
isolated('a new owner may take all locks after release, no growth or second unlock',async({roots,outer,inner,options})=>{
  const state={}
  let successor,used
  const io={...fs,unlinkSync(file){
    fs.unlinkSync(file)
    if(file===lock(outer)){
      assert.equal(obj(state.file).passed,false)
      successor=acquireGroup(roots)
      used=policy.measure(outer).bytes
    }
  }}
  const done=await coordinated({...options,io},workload(inner,state))
  assert.equal(done.passed,true)
  assert.deepEqual(obj(state.file),done)
  assert.ok(policy.measure(outer).bytes<=used)
  successor.check();successor.release()
})

const entries = ['m1-feedback-verify', 'm1-feedback-storage-verify', 'm1-todo-verify', 'm1-execution-implementation-check']
for (const entry of entries) isolated(entry + ' cannot enter while a group holds the lock', ({base,roots,outer}) => {
  // Redirect only this probe's policy to the synthetic root. The real CLI must
  // reject before mkdtemp or spawn. No business process is permitted here.
  const probe = path.join(base, 'probe.cjs')
  const source = [
    'const policy = require(' + JSON.stringify(require.resolve('./test-artifact-policy.cjs')) + ')',
    'policy.ARTIFACTS = ' + JSON.stringify(outer),
    "require('node:fs/promises').mkdtemp = async () => { throw Error('UNEXPECTED_RUN') }",
    "require('node:child_process').spawn = () => { throw Error('UNEXPECTED_CHILD') }",
    "if (process.env.DENY) policy.preflight = () => ({ready:false,reasons:['synthetic full volume']})"
  ]
  fs.writeFileSync(probe, source.join('\n'), {flag:'wx'})
  const run = env => spawnSync(process.execPath, ['--require', probe, path.join(__dirname, entry + '.cjs')],
    {env:{...cleanEnvironment(), ...env},windowsHide:true,encoding:'utf8',timeout:10000})
  const held = acquireGroup(roots)
  const before = policy.snapshot(outer)
  const blocked = run({})
  assert.equal(blocked.status, 1, blocked.stderr)
  assert.match(blocked.stderr, /EEXIST/)
  assert.deepEqual(policy.snapshot(outer), before)
  held.check()
  held.release()
  const denied = run({DENY:'1'})
  assert.equal(denied.status, 2, denied.stderr)
  assert.match(denied.stderr, /storage-admission/)
  assert.deepEqual(fs.readdirSync(outer), ['nested'])
})

for (const fault of ['release','execute','reserve','none']) isolated('single entry handoff ' + fault, async ({outer,roots}) => {
  const reportPath = path.join(outer,'nested','report.json')
  const report = {passed:true, protocol:'isolated-lock-fixture', completed:true}
  let handoff
  let observations = 0
  const adapter = {...policy, ARTIFACTS:outer, preflight(dir) {
    const sample = policy.preflight(dir)
    if (++observations===4 && fault==='reserve') sample.freeBytes=policy.LIMITS.reserveBytes-1
    return sample
  }, acquire(dir) {
    const release = policy.acquire(dir)
    return Object.assign(() => {
      assert.equal(obj(reportPath).passed, false)
      if (fault==='release') throw Error('release refused')
      release()
      handoff=acquireGroup(roots)
    },release)
  }}
  const launch = () => coordinator.runEntry(async () => {
    assert.throws(() => acquireGroup(roots), /EEXIST/)
    if (fault==='execute') throw Error('not joined')
    return {reportPath,report,summary:{passed:true,fixture:true}}
  },adapter)
  if(fault==='none'){
    await launch()
    assert.deepEqual(obj(reportPath), report)
    handoff.check()
    handoff.release()
  } else {
    await assert.rejects(launch(),fault==='execute'?/not joined/:fault==='reserve'?/free reserve/:/release refused/)
    assert.ok(exists(lock(outer)))
    if (fault!=='execute') assert.equal(obj(reportPath).passed,false)
    else assert.ok(!exists(reportPath))
  }
})
