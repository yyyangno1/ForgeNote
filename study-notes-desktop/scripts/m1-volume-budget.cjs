'use strict'
// Windows volume planning over measured inputs. Never starts a workload.
const assert = require('node:assert/strict')
const path = require('node:path')
const storage = require('./test-artifact-policy.cjs')
const GiB=2**30
const phaseLimits=Object.freeze({S2:2*GiB,S3:2*GiB,S4:4*GiB})
const digest=/^[0-9a-f]{64}$/
const guid=/^\\\\\?\\Volume\{[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\}\\$/i
const bytes=n=>Number.isSafeInteger(n)&&n>=0
function add(a,b){
  assert.ok(bytes(a)&&bytes(b)&&bytes(a+b),'Unsafe byte arithmetic')
  return a+b
}
function normalizedAbsolute(p){
  return typeof p==='string'&&/^[A-Z]:\\[^\\]/.test(p)&&!/[\/:*?"<>|\x00-\x1f]/u.test(p.slice(2))&&
    !/[. ]\\|[. ]$/u.test(p)&&path.win32.normalize(p)===p
}
function inside(parent,child){
  const diff=path.win32.relative(parent,child)
  return diff!==''&&diff!=='..'&&!diff.startsWith('..\\')&&!path.win32.isAbsolute(diff)
}

function reviewPlan(plan, baseline) {
  const root=baseline.activeRoot
  assert.ok(normalizedAbsolute(root),'Unexpected activity tree')
  assert.ok(Object.hasOwn(phaseLimits,plan.stage),'Unsupported stage')
  assert.match(plan.runId,/^[a-z0-9][a-z0-9-]{4,80}$/,'Exact run ID required')
  assert.ok(bytes(baseline.usedBytes)&&bytes(baseline.links),'Unknown active tree')
  const activityVolume=baseline.mounts[root[0]]
  assert.match(activityVolume,guid)
  const used=new Map(), seenPaths=[], byId=new Map()
  for(const [drive,id] of Object.entries(baseline.mounts)){
    assert.match(drive,/^[A-Z]$/)
    assert.match(id,guid)
    const canonical=id.toLowerCase()
    if (byId.has(canonical)) assert.equal(byId.get(canonical),id,'Inconsistent spelling of volume ID')
    byId.set(canonical,id)
    assert.ok(bytes(baseline.freeByVolume[id]),'Unverified physical volume free space')
  }
  const reasons=[]
  function need(ok,label){if(!ok) reasons.push(label)}
  need(baseline.links===0,'UNEXPECTED_ACTIVITY_LINKS')
  need(plan.boundWriteRootsAndPeaks===true && digest.test(plan.writeBoundsEvidenceSHA256||''),'WRITE_ROOTS_OR_PEAKS_UNVERIFIED')
  need(plan.sharedEntryCoordinationVerified===true,'SHARED_ENTRY_COORDINATION_UNVERIFIED')
  need(plan.unknownWriters===0&&plan.legacyLockState==='clear'&&plan.newLockState==='clear','UNKNOWN_WRITER_OR_LOCK')
  const basic=storage.decision(baseline.usedBytes,baseline.freeByVolume[activityVolume])
  reasons.push(...basic.reasons)
  let activePeak=0, addedRetained=0, tailCount=0
  const ids=new Set()
  for (const row of plan.writes) {
    assert.match(row.name,/^[a-z][a-z0-9-]+$/)
    assert.ok(!ids.has(row.name),'Duplicate writer')
    ids.add(row.name)
    assert.ok(normalizedAbsolute(row.path),'Noncanonical planned writer path')
    assert.ok(!seenPaths.some(p=>p.toLowerCase()===row.path.toLowerCase()||inside(p,row.path)||inside(row.path,p)),'Overlapping writer roots require one ledger entry')
    seenPaths.push(row.path)
    const actualRoot=baseline.verifiedRootVolumes[row.path]
    if(!actualRoot || actualRoot.runId!==plan.runId || !digest.test(actualRoot.rootBindingSHA256||'')){
      need(false,'WRITE_ROOT_NOT_BOUND_FOR_THIS_ROUND')
      continue
    }
    const id=actualRoot.volume
    assert.match(id,guid)
    assert.equal(row.volume,id,'Writer volume identity changed')
    assert.equal(baseline.mounts[row.path[0]],id,'Volume does not match its mount')
    assert.ok(used.has(id)||Object.hasOwn(baseline.freeByVolume,id),'Unknown physical writer volume')
    assert.ok(bytes(row.concurrentAllocatedBytes)&&bytes(row.activityLogicalPeak)&&bytes(row.retainedLogicalBytes),'Writer budget missing')
    assert.ok(row.retainedLogicalBytes<=row.activityLogicalPeak,'Retention exceeds activity peak')
    const insideActivity=inside(root,row.path)
    if(!insideActivity)assert.deepEqual([row.activityLogicalPeak,row.retainedLogicalBytes],[0,0],'Root-external writes must not masquerade as activity bytes')

    if(row.purpose==='terminal-proof'){
      assert.ok(insideActivity,'Terminal proof must be accounted as activity')
      const coexisting=add(add(row.terminalFinalBytes,row.atomicTemporaryBytes),row.failureEvidenceBytes)
      if(row.concurrentAllocatedBytes>0 && row.retainedLogicalBytes>=row.terminalFinalBytes && coexisting<=row.activityLogicalPeak && row.terminalFinalBytes>0)tailCount++
    }
    used.set(id,add(used.get(id)||0,row.concurrentAllocatedBytes))
    activePeak=add(activePeak,row.activityLogicalPeak)
    addedRetained=add(addedRetained,row.retainedLogicalBytes)
  }
  need(tailCount===1&&plan.failureAndAtomicTailIncluded===true,'TERMINAL_TAIL_NOT_BUDGETED')
  need(activePeak<=storage.LIMITS.runBytes&&add(baseline.usedBytes,activePeak)<=storage.LIMITS.totalBytes,'ACTIVITY_PEAK_OVER_LIMIT')
  const afterRetained=add(baseline.usedBytes,addedRetained)
  need(plan.stage==='S2'?afterRetained<=phaseLimits.S2:addedRetained<=phaseLimits[plan.stage],'STAGE_RETAINED_BYTES_OVER_TARGET')
  const volumeRows=[...used].map(([id,peak])=>{
    const required=add(storage.LIMITS.reserveBytes,peak)
    const free=baseline.freeByVolume[id]
    need(free>=required,'PHYSICAL_PEAK_OVER_RESERVE')
    return {volume:id,freeBytes:free,concurrentAdditionalBytes:peak,requiredFreeBytes:required}
  })
  return {stage:plan.stage,runId:plan.runId,modelDecision:reasons.length===0?'ENTRY_CONTRACT_SATISFIED':'ENTRY_REJECTED',
    reasons:[...new Set(reasons)], volumeRows, entryActivityBytes:baseline.usedBytes, activityPeakAdditionalBytes:activePeak,
    plannedRetainedActivityBytes:afterRetained, tailCount, executionIssued:false}
}

module.exports = { reviewPlan }
