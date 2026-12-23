'use strict'
// Test infrastructure. Distinguish measured locations, proposed allocations and proven ceilings.
const assert = require('node:assert/strict')
const path = require('node:path')
const fs = require('node:fs')
const { createHash } = require('node:crypto')
const MiB = 2 ** 20, GiB = 2 ** 30
const hash = data => createHash('sha256').update(data).digest('hex')
const safe = n => Number.isSafeInteger(n) && n >= 0
const size = Object.freeze({
  inputs: 4*MiB, inventory: 64*MiB, cleanup: 8*MiB, report: 4*MiB,
  replacement: 4*MiB, failure: 4*MiB, margin: 40*MiB
})
const tail = Object.values(size).reduce((a,b)=>a+b,0)
const body = 3840*MiB, temporary = 64*MiB, staging = 8*MiB, coordination = MiB
const whole = tail+body+temporary+staging+coordination
assert.equal(tail,128*MiB)
assert.equal(whole,4041*MiB)
function checkSize(slot, n) {
  assert.ok(Object.hasOwn(size,slot) && safe(n) && n<=size[slot], 'CONTROL_LIMIT:'+slot)
}
function checkpoint({ baseline, used, added, cFree, fFree, run, controls = 0, keep = false, pending = 0 }) {
  for (const n of [baseline,used,added,cFree,fFree,run,controls,pending]) assert.ok(safe(n),'UNKNOWN_CAPACITY')
  assert.ok(baseline<=2*GiB && used>=baseline,'UNEXPECTED_BASELINE')
  assert.ok(fFree >= 10*GiB + tail + staging + pending && cFree >= 10*GiB, 'RESERVE')
  assert.ok(used<=10*GiB-tail-pending, 'TOTAL_CAP')
  assert.ok(controls<=run && run-controls<=body && controls+pending<=tail && added<=temporary,'WRITER_CAP')
  assert.ok(used-baseline===run+added,'UNASSIGNED_GROWTH')
  assert.ok(used-baseline<=body+tail+temporary-pending, 'ROUND_CAP')
  if (keep) {
    assert.ok(run<=1983*MiB && used-baseline<=2*GiB,'RETAINED_CAP')
    assert.ok(used<=6*GiB,'NO_NEXT_HEADROOM')
  }
}
function bind(policy, target, directory, volume, round) {
  assert.match(round,/^[a-z0-9][a-z0-9-]{4,80}$/)
  assert.equal(path.resolve(target),target)
  const root=path.parse(target).root
  const dir=directory ? target : path.dirname(target)
  const dev=String(fs.lstatSync(root,{bigint:true}).dev)
  const chain=[]
  for (let d=dir; d!==root; d=path.dirname(d)) {
    const id=policy.stable(d,true)
    assert.equal(id.dev,dev,'Volume changed under ancestor')
    chain.push({d,...id})
  }
  const id=policy.stable(target,directory)
  assert.equal(id.dev,dev,'Volume changed at target')
  const descriptor={round,target,directory,volume,chain,id}
  return {runId:round,volume,identity:id,rootBindingSHA256:hash(JSON.stringify(descriptor))}
}
function bindWriters({ policy, round, locations, volumes, outer }) {
  const specs=[
    ['workload',locations.workload,true,5888*MiB,body+tail,1983*MiB],
    ['environment',locations.environment,true,224*MiB,temporary,temporary],
    ['publication',locations.publication,true,24*MiB,0,0],
    ['outer-lock',locations.outerLock,false,4*MiB,coordination/2,0],
    ['legacy-lock',locations.legacyLock,false,4*MiB,0,0],
    ['windows-profile',locations.profile,true,512*MiB,0,0]
  ]
  const verifiedRootVolumes={}, writes=[]
  for (const [name,file,directory,allocated,peak,retained] of specs) {
    const letter = file[0]
    assert.ok(Object.hasOwn(volumes,letter),'Unmeasured drive')
    const volume = volumes[letter].id
    assert.ok(!Object.hasOwn(verifiedRootVolumes,file))
    const binding=bind(policy,file,directory,volume,round)
    verifiedRootVolumes[file]=binding
    if(!directory) {
      const bytes=fs.readFileSync(file)
      const value=JSON.parse(bytes)
      assert.ok(bytes.length<=coordination/2 && value.group===round && value.pid===process.pid,'FOREIGN_LOCK')
    }
    const row={name,path:file,volume,concurrentAllocatedBytes:allocated,activityLogicalPeak:peak,retainedLogicalBytes:retained}
    if(name==='workload')Object.assign(row,{purpose:'terminal-proof',terminalFinalBytes:size.report,
      atomicTemporaryBytes:size.replacement,failureEvidenceBytes:size.failure,additionalControls:tail-size.report-size.replacement-size.failure})
    writes.push(row)
  }
  assert.equal(path.dirname(locations.outerLock),outer)
  assert.equal(path.dirname(locations.workload),outer)
  return {writes,verifiedRootVolumes}
}
function assess({policy,round,capacity,locations,volumes,outer,observation}) {
  assert.equal(capacity.directory,outer)
  assert.equal(capacity.measured.bytes,capacity.usedBytes)
  assert.ok(capacity.ready && capacity.measured.links===0)
  const { reviewPlan } = require('./m1-volume-budget.cjs')
  const {writes,verifiedRootVolumes}=bindWriters({policy,round,locations,volumes,outer})
  const mounts={}, freeByVolume={}
  for (const [drive,{id,free}] of Object.entries(volumes)) {
    if (Object.hasOwn(freeByVolume,id)) assert.equal(freeByVolume[id],free,'Conflicting free space for the same volume')
    mounts[drive]=id
    freeByVolume[id]=free
  }
  const baseline={activeRoot:outer,usedBytes:capacity.usedBytes,links:capacity.measured.links,mounts,
    verifiedRootVolumes,freeByVolume}
  // The native job probe accounts for its own descendants only. Classify known writer methods
  // by evidence type, never by a caller-supplied grant or a checksum of a proposed limit.
  const obligations = [
    ['workload','build, native cache, TAP, fixture and worker writes',observation.buildAndTest],
    ['environment','clean fork, nested cache and effective temp writes',observation.environment],
    ['windows-profile','standard token, profile allocation and service writes',observation.profile]
  ]
  const unproven=obligations.flatMap(([name,scope,sample])=>{
    const row=writes.find(w=>w.name===name)
    assert.ok(sample && typeof sample.source==='string' && sample.source.length)
    // No sample (including an I/O count for a finished Job) enforces future writes.
    const missing=[]
    if(name==='workload') {
      assert.equal(sample.type,'sampled')
      if(!sample.fullJobAttached) missing.push('job ownership and exit for both builds and all suite processes')
      missing.push('pre-write bounds for native outputs, TAP, fixture growth and failures')
    }
    if(name==='environment') {
      assert.equal(sample.type,'routing sample')
      missing.push('complete destination enforcement and concurrent temporary allocation including clean forks')
    }
    if(name==='windows-profile') {
      assert.equal(sample.type,'before and after only')
      missing.push('dedicated-token runtime and allocation bound for profile and indirect service writes')
    }
    return missing.length?[{name,scope,path:row.path,volume:row.volume,source:sample.source,missing}]:[]
  })
  const plan={stage:'S3',runId:round,sharedEntryCoordinationVerified:true,unknownWriters:0,
    legacyLockState:'clear',newLockState:'clear',failureAndAtomicTailIncluded:true,
    boundWriteRootsAndPeaks:unproven.length===0,writes}
  const result=reviewPlan(plan,baseline)
  assert.equal(result.tailCount,1,'Missing terminal row')
  assert.equal(result.volumeRows.length,new Set(writes.map(row=>row.volume)).size)
  if(unproven.length) assert.equal(result.modelDecision,'ENTRY_REJECTED','Missing enforcement must block')
  if(capacity.usedBytes>2*GiB) {result.reasons.push('S2_BASELINE_OVER_TARGET'); result.modelDecision='ENTRY_REJECTED'}
  return {...result,accounting:{round,controllerCaps:size,tail,body,temporary,staging,coordination,
    peakBudget:whole,unallocated:policy.LIMITS.runBytes-whole,
    aggregateLogicalCeilingIsConditional:true,stagedOutsideActivity:true,retainedOnlyOnSuccess:true},
    proposedWrites:writes,measuredLocations:verifiedRootVolumes,unproven}
}
function writer({policy,runRoot,observe}) {
  const dir=path.join(runRoot,'retention')
  const files=new Map([
    [path.join(runRoot,'inputs.json'),'inputs'],[path.join(runRoot,'report.json'),'report'],
    [path.join(dir,'test-result-and-plan.json'),'inventory'],[path.join(dir,'cleanup.json'),'cleanup'],
    [path.join(runRoot,'failure.json'),'failure']])
  const written=new Map()
  const identity=policy.stable(runRoot,true)
  function write(file,value,io=fs) {
    const slot=files.get(file)
    assert.ok(slot,'Unregistered control path')
    assert.deepEqual(policy.stable(runRoot,true),identity,'Run root changed')
    const bytes=Buffer.from(JSON.stringify(value,null,2))
    value=JSON.parse(bytes)
    checkSize(slot,bytes.length)
    if(slot==='report') {
      checkSize('replacement',bytes.length)
      assert.equal(value.passed,false,'Passing reports require isolated publication')
      assert.notEqual(value.implementationRegressionPassed,true,'No provisional regression pass')
    }
    if(written.has(slot)) {
      assert.equal(slot,'report','Control already written')
      const last=written.get(slot)
      assert.deepEqual(policy.stable(file),last.identity,'Previous control replaced')
      assert.equal(hash(fs.readFileSync(file)),last.sha256,'Previous control modified')
    } else assert.throws(()=>fs.lstatSync(file),{code:'ENOENT'})
    if(path.dirname(file)===dir)policy.stable(dir,true)
    checkpoint({...observe(),pending:bytes.length})
    // Serialize once for authority. Never trust a second caller-controlled toJSON.
    const result=policy.atomicJSON(file,value,io)
    assert.equal(result.sha256,hash(bytes),'Serialized bytes differ')
    written.set(slot,{identity:policy.stable(file),sha256:result.sha256})
    return result
  }
  write.controls=()=>{
    let sum=0
    for(const [file,slot] of files) {
      const item=written.get(slot)
      if(item) {
        assert.deepEqual(policy.stable(file),item.identity)
        sum+=fs.lstatSync(file).size
      }
    }
    return sum
  }
  return write
}

// Reserve both the cleanup receipt and the report that embeds it before the first deletion.
const bytesOf = value => Buffer.byteLength(JSON.stringify(value,null,2))
function cleanupBound({plans,retained,safetyFailures,result,proof}) {
  // A single removal error aborts the loop. Allow all paths in BOTH retained and
  // deleted lists, plus one maximum escaped error. Include the nested report too.
  const longest=plans.reduce((s,p)=>bytesOf(p.path)>bytesOf(s)?p.path:s,'')
  const worst={
    completed:false,passed:false,deleted:plans.map(p=>p.path),
    retained:retained.concat(plans.map(p=>({path:p.path,reason:'Cleanup aborted; original retained'}))),
    failures:safetyFailures.concat([{path:longest,error:'\u0000'.repeat(2048)}]),plan:proof,
    rawEvidenceRetired:false,exactOriginalFilesRecoverable:false,reconstruction:'x'.repeat(256)
  }
  const cleanup=bytesOf(worst)
  checkSize('cleanup',cleanup)
  // Extra space for capacityAfter, lifecycle fields and bounded diagnostics.
  checkSize('report',bytesOf({...result,retention:worst})+32*1024)
  return cleanup
}
function retire({policy,write,observe},tracker,result) {
  return policy.recordAndRetire(tracker,result,{
    write,
    remove: policy.removeSealed,
    reserve(plan) {
      const pending=cleanupBound(plan)
      // Never credit future deletions. Include failure and replacement concurrently.
      checkpoint({...observe(),pending:pending+size.failure+size.replacement})
      return pending
    }
  })
}

// Only after verified success, for retained negative-test junctions. No link
// traversal, retirement permission, or exception for initial admission.
function classifyJunction({holder,relative,target,root,owners}) {
  const owner=owners.get(holder)
  assert.ok(owner && path.dirname(holder)===root,'Unregistered link holder')
  const name=path.basename(holder)
  const exact=(kind,expected,where)=>{
    assert.equal(relative,path.normalize(expected),'Unexpected junction path')
    assert.equal(target,where,'Unexpected junction target')
    return kind
  }
  if(/^m1-profile-copy-test-[a-zA-Z0-9]{6}$/.test(name))
    return exact('profile','source/junction',path.join(holder,'outside'))
  if(/^m1-flow-[a-zA-Z0-9]{6}$/.test(name))
    return exact('flow','restore-history',path.join(holder,'outside'))
  if(/^m1-upgrade-copy-[a-zA-Z0-9]{6}$/.test(name)){
    for(const [kind,sub,file] of [
      ['notes','notes-v1','notes.v1-backup.json'],
      ['v1',"中文 空格与'&",'learning/learning.json.v1-backup'],
      ['v2','learning-v2','learning/learning.json.v2-backup']])
      if(relative===path.join(sub,file))return exact(kind,relative,path.join(holder,sub,'外部合成目录'))
  }
  const raw=/^m1-raw-[a-zA-Z0-9]{6}$/.test(name)
  assert.ok(raw || /^m1-history-[a-zA-Z0-9]{6}$/.test(name),'Unknown junction role')
  const other=raw?target:path.dirname(target)
  assert.ok(other!==holder && path.dirname(other)===root && owners.get(other)?.pid===owner.pid,'Unregistered cross-owner target')
  assert.match(path.basename(other),raw?/^m1-raw-outside-[a-zA-Z0-9]{6}$/:/^m1-history-[a-zA-Z0-9]{6}$/)
  return raw?exact('raw','learning',other):exact('history','restore-history',path.join(other,'restore-history'))
}
function junctionInventory(policy,tracker) {
  const root=tracker.config.artifactRoot
  const owners=new Map(policy.owners(tracker).map(row=>[row.path,row]))
  const list=[]
  function visit(folder) {
    const identity=policy.stable(folder,true)
    for(const entry of fs.readdirSync(folder,{withFileTypes:true})){
      const file=path.join(folder,entry.name)
      const stat=fs.lstatSync(file,{bigint:true})
      if(stat.isDirectory()) {visit(file);continue}
      if(stat.isFile())continue
      assert.ok(stat.isSymbolicLink())
      const holder=path.join(root,path.relative(root,file).split(path.sep)[0])
      const relative=path.relative(holder,file)
      const target=fs.readlinkSync(file).replace(/^\\\\\?\\(?=[A-Z]:\\)/,'')
      assert.equal(target,path.resolve(target))
      const kind=classifyJunction({holder,relative,target,root,owners})
      const row=owners.get(holder)
      assert.equal(policy.alive(row.pid),false,'Creating process still active')
      assert.deepEqual(policy.stable(holder,true),row.identity)
      const other=path.join(root,path.relative(root,target).split(path.sep)[0])
      assert.deepEqual(policy.stable(other,true),owners.get(other).identity)
      for(let d=other;d!==target;){
        d=path.join(d,path.relative(d,target).split(path.sep)[0])
        policy.stable(d,true)
      }
      const targetIdentity=policy.stable(target,true)
      const id=[stat.dev,stat.ino,stat.birthtimeNs].map(String)
      const check=fs.lstatSync(file,{bigint:true})
      assert.ok(check.isSymbolicLink())
      assert.deepEqual([check.dev,check.ino,check.birthtimeNs].map(String),id)
      list.push({kind,file,target,id,targetIdentity,creator:row.pid})
    }
    assert.deepEqual(policy.stable(folder,true),identity)
  }
  visit(root)
  list.sort((a,b)=>a.kind.localeCompare(b.kind,'en'))
  assert.deepEqual(list.map(row=>row.kind),['flow','history','notes','profile','raw','v1','v2'])
  return {list,sha256:hash(JSON.stringify(list))}
}
module.exports={classifyJunction,junctionInventory,size,tail,body,temporary,staging,coordination,whole,checkSize,checkpoint,bindWriters,assess,writer,cleanupBound,retire}
