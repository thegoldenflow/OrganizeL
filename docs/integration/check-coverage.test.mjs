// Synthetic fixtures validate the checker only. No product acceptance results here.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {audit,inputs,template,verify} from './check-coverage.mjs'
const files=inputs()
const ids=audit(files)
const head='a'.repeat(40)
const mutate=(key,from,to)=>{
  const changed=files[key].replace(from,to)
  assert.notEqual(changed,files[key])
  return {...files,[key]:changed}
}
test('133 IDs, dual-source differences and 19 extra pairs are kept',()=>{
  assert.equal(new Set(ids.map(x=>x.split('.')[0])).size,133)
  assert.equal(ids.length,201)
  assert.deepEqual(ids.filter(x=>x.startsWith('B08.')),['B08.V1','B08.V2','B08.EXT','B08.EDGE','B08.BACKOUT'])
  assert(!ids.includes('E01.V2') && ids.includes('E01.EXT') && ids.includes('E01.V1'))
})
test('deleted, duplicated and replaced IDs are blocked',()=>{
  assert.throws(()=>audit(mutate('matrix',/^\| M03 .+\n/m,'')),/missing feature/)
  assert.throws(()=>audit(mutate('matrix','| G01 |','| G02 |')),/duplicate/)
  assert.throws(()=>audit(mutate('matrix','| B01 |','| B44 |')),/missing feature/)
})
test('silently losing an extension or swapping two equal counts is blocked',()=>{
  assert.throws(()=>audit(mutate('matrix','V1/V2/EXT','V1/V2')),/origin counts/)
  const swapped=files.matrix.replace('| V1 | P2 |','| SWAP | P2 |')
    .replace('| V2 | P2 |','| V1 | P2 |').replace('| SWAP | P2 |','| V2 | P2 |')
  assert.throws(()=>audit({...files,matrix:swapped}),/inventory mismatch/)
})
test('priority status and actual rollback instructions are checked separately',()=>{
  assert.throws(()=>audit(mutate('matrix','| 重点 |','| 常规 |')),/priority set/)
  assert.throws(()=>audit(mutate('priority','- **BACKOUT**','- **TODO**')),/missing BACKOUT/)
})
test('weakened acceptance language and unrelated V2 file fail',()=>{
  assert.throws(()=>audit(mutate('matrix','五种都能单独选择','可选')),/changed/)
  assert.throws(()=>audit({...files,v2:files.v1}))
})
function fixtures(){
  const report=template(ids)
  report.revision=head
  const log={revision:head,results:[]}
  for(const entry of report.cases){
    Object.assign(entry,{test:'fixture-'+entry.id,status:'passed',file:'fixture.json'})
    log.results.push({id:entry.id,status:'passed',test:entry.test,observed:'synthetic test of schema'})
  }
  return {report,log}
}
test('empty, pending and stale receipts are blocked',()=>{
  const blank=template(ids)
  blank.revision=head
  assert.throws(()=>verify(ids,blank,head,()=>{}),/not passed/)
  const {report,log}=fixtures()
  assert.throws(()=>verify(ids,report,'b'.repeat(40),()=>log),/wrong candidate/)
  assert.throws(()=>verify(ids,report,head,()=>({...log,revision:'stale'})),/stale/)
})
test('one missing check, duplicate, failure, skip or empty observation blocks the set',()=>{
  const {report,log}=fixtures()
  verify(ids,report,head,()=>log)
  for(const x of ['G01.V1','B08.EXT','G06.EDGE','L10.BACKOUT']){
    const bad={...report,cases:report.cases.filter(t=>t.id!==x)}
    assert.throws(()=>verify(ids,bad,head,()=>log),/missing or unexpected/)
  }
  assert.throws(()=>verify(ids,{...report,cases:[...report.cases,report.cases[0]]},head,()=>log),/duplicate/)
  for(const patch of [{status:'failed'},{status:'skipped'},{observed:''},{test:'different'}]){
    const invalid=structuredClone(log)
    Object.assign(invalid.results[3],patch)
    assert.throws(()=>verify(ids,report,head,()=>invalid),/result missing/)
  }
})
