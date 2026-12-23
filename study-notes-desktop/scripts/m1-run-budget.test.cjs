'use strict'
const {test}=require('node:test')
const {spawnSync}=require('node:child_process')
const {randomUUID}=require('node:crypto')
const path=require('node:path'),fs=require('node:fs'),assert=require('node:assert/strict')
const budget=require('./m1-run-budget.cjs')
const coordinator=require('./m1-entry-coordinator.cjs')
const policy=require('./test-artifact-policy.cjs')
const {reviewPlan}=require('./m1-volume-budget.cjs')
const {sha}=policy
const missing=file=>{try{fs.lstatSync(file);return false}catch(e){if(e.code==='ENOENT')return true;throw e}}
const json=file=>JSON.parse(fs.readFileSync(file))
const MiB=2**20,GiB=2**30
fs.mkdirSync(policy.ARTIFACTS,{recursive:true})
policy.stable(policy.ARTIFACTS,true)

// This is a portable model, with synthetic Windows paths and no claim of measured write bounds.
const F='\\\\?\\Volume{'+randomUUID()+'}\\', C='\\\\?\\Volume{'+randomUUID()+'}\\'
function replay(freeF=16*GiB,freeC=10*GiB+512*MiB,mutate=()=>{}) {
  const activeRoot='X:\\validation', runId=randomUUID()
  const verifiedRootVolumes={}
  const writes=[
    ['workload',activeRoot+'\\work',5888,3968,1983],
    ['environment',activeRoot+'\\env',224,64,64],
    ['publication','X:\\staged',24,0,0],
    ['outer-lock',activeRoot+'\\.test-storage.lock',4,0.5,0],
    ['legacy-lock','X:\\legacy\\.test-storage.lock',4,0,0],
    ['windows-profile','Y:\\profile',512,0,0]
  ].map(([name,file,allocated,peak,keep])=>{
    const volume=file[0]==='X'?F:C
    verifiedRootVolumes[file]={runId,volume,rootBindingSHA256:sha(file)}
    return {name,path:file,volume,concurrentAllocatedBytes:allocated*MiB,activityLogicalPeak:peak*MiB,retainedLogicalBytes:keep*MiB}
  })
  Object.assign(writes[0],{purpose:'terminal-proof',terminalFinalBytes:4*MiB,atomicTemporaryBytes:4*MiB,failureEvidenceBytes:4*MiB})
  const plan={runId,stage:'S3',failureAndAtomicTailIncluded:true,sharedEntryCoordinationVerified:true,
    legacyLockState:'clear',newLockState:'clear',unknownWriters:0,boundWriteRootsAndPeaks:false,writes}
  const input={activeRoot,usedBytes:GiB,links:0,mounts:{X:F,Y:C},freeByVolume:{[F]:freeF,[C]:freeC},verifiedRootVolumes}
  mutate(plan,input)
  return reviewPlan(plan,input)
}
const result=replay()
test('sampled peaks can never issue admission',()=>{
  assert.equal(result.executionIssued,false)
  assert.equal(result.modelDecision,'ENTRY_REJECTED')
  assert.equal(result.tailCount,1)
  assert.deepEqual(result.reasons,['WRITE_ROOTS_OR_PEAKS_UNVERIFIED'])
})
test('drive aliases must share the same physical reserve',()=>{
  const shared=replay(16*GiB,undefined,(plan,input)=>{
    input.mounts.Y=F
    const row=plan.writes.at(-1)
    row.volume=F
    input.verifiedRootVolumes[row.path].volume=F
  })
  assert.equal(shared.volumeRows.length,1)
  assert.equal(shared.volumeRows[0].requiredFreeBytes,16*GiB+512*MiB)
  assert.ok(shared.reasons.includes('PHYSICAL_PEAK_OVER_RESERVE'))
})
test('missing physical free space cannot be assumed to be zero',()=>{
  assert.throws(()=>replay(undefined,undefined,(_,input)=>delete input.freeByVolume[C]),/Unverified physical/)
})
test('binding to a different mount fails even if the ledger and row agree',()=>{
  assert.throws(()=>replay(undefined,undefined,(_,input)=>{input.mounts.Y=F}),/match its mount/)
})
test('independent sum of all tail slots including replacement, staging and coordination',()=>{
  assert.deepEqual([budget.whole,budget.tail,policy.LIMITS.runBytes-budget.whole],[4041,128,55].map(n=>n*MiB))
  assert.equal(Object.values(budget.size).reduce((a,b)=>a+b,0),budget.tail)
  assert.deepEqual(result.volumeRows.map(r=>r.concurrentAdditionalBytes),[6*GiB,512*MiB])
  assert.equal(result.activityPeakAdditionalBytes,(3968+64+0.5)*MiB)
  assert.equal(result.plannedRetainedActivityBytes-result.entryActivityBytes,2047*MiB)
})
test('exact reserve, missing whole-tree enforcement still blocks',()=>{
  assert.deepEqual(replay().reasons,['WRITE_ROOTS_OR_PEAKS_UNVERIFIED'])
})
for(const [f,c] of [[16*GiB-1,undefined],[undefined,10*GiB+512*MiB-1],[14*GiB,undefined]])
  test('each volume must meet its own peak '+f+' '+c,()=>assert.ok(replay(f,c).reasons.includes('PHYSICAL_PEAK_OVER_RESERVE')))
test('overlap cannot be counted twice',()=>assert.throws(()=>replay(undefined,undefined,p=>p.writes[1].path=path.win32.join(p.writes[0].path,'nested')),/Overlapping/))
test('foreign round binding cannot be used',()=>assert.ok(replay(undefined,undefined,p=>p.runId=randomUUID()).reasons.includes('WRITE_ROOT_NOT_BOUND_FOR_THIS_ROUND')))
test('different volume ID refused',()=>assert.throws(()=>replay(undefined,undefined,p=>p.writes[0].volume=C),/identity changed/))
test('insufficient terminal row denied',()=>assert.ok(replay(undefined,undefined,p=>p.writes[0].atomicTemporaryBytes=4*GiB).reasons.includes('TERMINAL_TAIL_NOT_BUDGETED')))
for(const [slot,n] of Object.entries(budget.size))test('exact and +1 bytes for '+slot,()=>{
  budget.checkSize(slot,n);assert.throws(()=>budget.checkSize(slot,n+1),/CONTROL_LIMIT/)
})
const base={baseline:GiB,used:GiB,added:0,cFree:11*GiB,fFree:18*GiB,run:0}
for(const [name,delta,re] of [
  ['missing free',{cFree:NaN},/UNKNOWN_CAPACITY/],
  ['missing F tail reserve',{fFree:10*GiB+budget.staging+budget.tail-1},/RESERVE/],
  ['C reserve minus one',{cFree:10*GiB-1},/RESERVE/],
  ['unassigned outer growth',{used:GiB+1},/UNASSIGNED_GROWTH/],
  ['oversize body before any tail',{run:budget.body+1},/WRITER_CAP/],
  ['oversize independent tmp',{added:budget.temporary+1},/WRITER_CAP/],
  ['exhausted tail',{controls:budget.tail,run:budget.tail,pending:1},/WRITER_CAP/],
  ['retention plus one',{run:1983*MiB+1,used:GiB+1983*MiB+1,keep:true},/RETAINED_CAP/],
  ['s2 plus one',{baseline:2*GiB+1,used:2*GiB+1},/UNEXPECTED_BASELINE/],
  ['unknown extra bytes',{pending:-1},/UNKNOWN_CAPACITY/],
  ['total room plus one',{used:10*GiB-budget.tail+1},/TOTAL_CAP/]
]) test(name,()=>assert.throws(()=>budget.checkpoint({...base,...delta}),re))
test('body, temporary data and full tail can coexist at the allocation boundary',()=>{
  budget.checkpoint({...base,run:budget.body,used:GiB+budget.body+budget.temporary,added:budget.temporary,pending:budget.tail})
})
function isolated(name,fn){
  test(name,async()=>{
    const d=fs.mkdtempSync(path.join(policy.ARTIFACTS,'budget-selftest-'))
    const identity=policy.stable(d,true)
    const dir=fs.mkdtempSync(path.join(d,'retention-selftest-'))
    const file=path.join(dir,'report.json')
    const observe=()=>{const run=policy.measure(d).bytes;return {...base,run,used:GiB+run}}
    const write=budget.writer({policy,runRoot:dir,observe})
    await fn({d,dir,file,observe,write})
    const seal=policy.snapshot(d)
    assert.deepEqual(seal.directories[''],identity)
    assert.ok(policy.measure(d).bytes<64*1024)
    for(const key of Object.keys(seal.files))assert.match(path.basename(key),/^(?:report\.json(?:\.[a-f0-9-]+\.tmp|\.prior)?|inputs\.json|failure\.json|test-result-and-plan\.json|cleanup\.json|owner\.json|\d+-[a-f0-9-]+\.json|sample|raw\.tap|\.test-storage\.lock)$/)
    policy.removeSealed(d,seal)
  })
}
isolated('unregistered file refused',({dir,write})=>assert.throws(()=>write(path.join(dir,'other'),{}),/Unregistered/))
isolated('committed report can never go green through ordinary writer',({file,write})=>{
  assert.throws(()=>write(file,{passed:true}),/Passing reports/)
  assert.ok(missing(file))
})
isolated('UTF8 bytes, not JS length; oversized report rejected before temporary creation',({dir,file,write})=>{
  assert.throws(()=>write(file,{passed:false,x:'证'.repeat(1400000)}),/CONTROL_LIMIT:report/)
  assert.deepEqual(fs.readdirSync(dir),[])
})
isolated('input slot cannot be reused',({dir,write})=>{
  const file=path.join(dir,'inputs.json')
  write(file,{a:0});assert.throws(()=>write(file,{a:1}),/already written/)
  assert.deepEqual(json(file),{a:0})
})
isolated('same bytes new file rejected',({file,write})=>{
  write(file,{passed:false});fs.renameSync(file,file+'.prior')
  fs.copyFileSync(file+'.prior',file,fs.constants.COPYFILE_EXCL)
  assert.throws(()=>write(file,{passed:false}),/Previous control replaced/)
})
isolated('fsync failure leaves only old nonpassing report',({file,write})=>{
  write(file,{passed:false,phase:1})
  assert.throws(()=>write(file,{passed:false,phase:2},{...fs,fsyncSync(){throw Error('denied')}}),/denied/)
  assert.equal(json(file).phase,1)
})
isolated('serialization cannot be changed between estimate and write',({file,write})=>{
  let count=0
  write(file,{toJSON(){return {passed:count++>0}}})
  assert.equal(count,1);assert.equal(json(file).passed,false)
})
function fixture({d,dir}) {
  const tracker=policy.createTracker(dir,d)
  const sample=fs.mkdtempSync(path.join(d,'local-store-test-'))
  fs.writeFileSync(path.join(sample,'sample'),'synthetic',{flag:'wx'})
  const completed=spawnSync(process.execPath,['-e','process.exitCode=0'],{windowsHide:true,timeout:5000})
  assert.equal(completed.status,0)
  const row={version:1,pid:completed.pid,token:tracker.config.token,path:sample,identity:policy.stable(sample,true)}
  policy.atomicJSON(path.join(tracker.directory,'owners',row.pid+'-'+randomUUID()+'.json'),row)
  const tap=Buffer.from('# tests 1\n# pass 1\n# fail 0\n# cancelled 0\n# skipped 0\n# todo 0\n')
  const file=path.join(dir,'raw.tap')
  fs.writeFileSync(file,tap,{flag:'wx'})
  const result={completed:true,passed:true,evidence:{path:file,sha256:sha(tap)}}
  return {tracker,result,sample}
}
for(const fail of ['plan','reserve','receipt','late-receipt','unlink','none'])isolated('retirement '+fail,ctx=>{
  const {tracker,result,sample}=fixture(ctx)
  const plan=path.join(tracker.directory,'test-result-and-plan.json')
  const cleanup=path.join(tracker.directory,'cleanup.json')
  if(fail==='receipt')fs.writeFileSync(cleanup,'pre-existing',{flag:'wx'})
  const write=(file,value)=>{
    if(file===plan&&fail==='plan')throw Error('inventory denied')
    const proof=ctx.write(file,value)
    if(file===plan&&fail==='late-receipt')fs.writeFileSync(cleanup,'other owner',{flag:'wx'})
    return proof
  }
  const observe=()=>({...ctx.observe(),cFree:fail==='reserve'?0:11*GiB})
  const run=()=>budget.retire({policy:fail==='unlink'?{...policy,removeSealed(){throw Error('x'.repeat(2049))}}:policy,write,observe},tracker,result)
  if(fail==='none'||fail==='unlink'){
    const receipt=run()
    assert.equal(receipt.passed,fail==='none')
    assert.deepEqual(json(cleanup),receipt)
    assert.equal(missing(sample),fail==='none')
    if(fail==='unlink')assert.equal(receipt.failures[0].error.length,2048)
  }else{
    assert.throws(run,fail==='plan'?/inventory denied/:fail==='reserve'?/RESERVE/:/Existing retention receipt: cleanup/)
    assert.equal(fs.readFileSync(path.join(sample,'sample'),'utf8'),'synthetic')
    assert.equal(missing(plan),fail==='plan'||fail==='receipt')
    if(fail==='receipt'||fail==='late-receipt') {
      assert.equal(fs.readFileSync(cleanup,'utf8'),fail==='receipt'?'pre-existing':'other owner')
    }
  }
})
test('nested cleanup must also fit the final report before deletion',()=>{
  assert.throws(()=>budget.cleanupBound({plans:[],retained:[],safetyFailures:[],result:{x:'a'.repeat(4*MiB-64)},proof:{}}),/CONTROL_LIMIT:report/)
})
test('large retention failure list rejected before any write',()=>{
  assert.throws(()=>budget.cleanupBound({plans:[],retained:[{reason:'x'.repeat(8*MiB)}],safetyFailures:[],result:{},proof:{}}),/CONTROL_LIMIT:cleanup/)
})
isolated('synthetic complete lifecycle holds until sealed cleanup and late commit',async ctx=>{
  const {d,dir}=ctx
  const legacy=path.join(d,'legacy'),inner=path.join(dir,'inner')
  fs.mkdirSync(legacy);fs.mkdirSync(inner)
  let blocked=false,file
  const grant=({round})=>round
  const final=await coordinator.coordinated({outer:dir,inner,legacy,stageRoot:d,policy,authorize:grant,verifyExit:grant,
    verifyDraft({round,stagedFile,reportPath}){
      assert.equal(json(reportPath).passed,false);assert.equal(json(stagedFile).passed,true)
      blocked=true;return round
    }},async(capacity,register,round)=>{
      const runRoot=fs.mkdtempSync(path.join(inner,'retention-selftest-'))
      file=path.join(runRoot,'report.json')
      const write=budget.writer({policy,runRoot,observe:ctx.observe})
      write(file,{passed:false,round})
      const {tracker,result}=fixture({d:inner,dir:runRoot})
      register(tracker)
      result.implementationRegressionPassed=true
      result.retention=budget.retire({policy,write,observe:ctx.observe},tracker,result)
      write(file,{...result,passed:false,implementationRegressionPassed:false,lifecyclePending:true,testPassedBeforeLifecycle:true})
      return result
    })
  assert.ok(blocked&&final.passed)
  assert.deepEqual(json(file),final)
  for(const root of [dir,inner,legacy])assert.ok(missing(path.join(root,'.test-storage.lock')))
})

isolated('never publish secondary success while main field is false',({file,write})=>{
  assert.throws(()=>write(file,{passed:false,implementationRegressionPassed:true}),/provisional/)
  assert.ok(missing(file))
})
test('catalog of retained negative-test junctions with bound creators and targets',()=>{
  const root=policy.ARTIFACTS
  const fixtures=[
    ['profile','m1-profile-copy-test','source/junction',null,'outside'],
    ['flow','m1-flow','restore-history',null,'outside'],
    ['raw','m1-raw','learning','m1-raw-outside',''],
    ['history','m1-history','restore-history','m1-history','restore-history'],
    ['notes','m1-upgrade-copy','notes-v1/notes.v1-backup.json',null,'notes-v1/外部合成目录'],
    ['v1','m1-upgrade-copy',"中文 空格与'&/learning/learning.json.v1-backup",null,"中文 空格与'&/外部合成目录"],
    ['v2','m1-upgrade-copy','learning-v2/learning/learning.json.v2-backup',null,'learning-v2/外部合成目录']
  ]
  for(const [kind,base,rel,other,dest] of fixtures){
    const holder=path.join(root,base+'-abc123')
    const owner=other?path.join(root,other+'-123abc'):holder
    const owners=new Map([[holder,{pid:1}],[owner,{pid:1}]])
    const target=path.join(owner,dest)
    const input={root,holder,relative:path.normalize(rel),target,owners}
    assert.equal(budget.classifyJunction(input),kind)
    assert.throws(()=>budget.classifyJunction({...input,relative:'invented'}))
    assert.throws(()=>budget.classifyJunction({...input,target:path.dirname(root)}))
    if(other){
      owners.set(owner,{pid:2})
      assert.throws(()=>budget.classifyJunction(input),/cross-owner/)
    }
    owners.delete(holder)
    assert.throws(()=>budget.classifyJunction(input),/Unregistered/)
  }
})
isolated('zero links after completed suite is not a matching seven-link inventory',({d,dir})=>{
  const tracker=policy.createTracker(dir,d)
  assert.throws(()=>budget.junctionInventory(policy,tracker),/deep-equal/)
})
isolated('body alone cannot use the reserved 128 MiB, even for cleanup',ctx=>{
  const {tracker,result,sample}=fixture(ctx)
  const observe=()=>({...ctx.observe(),run:budget.body+1,used:GiB+budget.body+1})
  assert.throws(()=>budget.retire({policy,write:ctx.write,observe},tracker,result),/WRITER_CAP/)
  assert.equal(fs.readFileSync(path.join(sample,'sample'),'utf8'),'synthetic')
})
test('missing bytes in previous baseline cannot offset current growth',()=>{
  assert.throws(()=>budget.checkpoint({...base,run:100,used:GiB+99}),/UNASSIGNED_GROWTH/)
})
