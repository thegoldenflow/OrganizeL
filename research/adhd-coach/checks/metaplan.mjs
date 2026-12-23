// Run only on a trusted, pinned MetaPlan checkout. No Electron or model invocation.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {stripTypeScriptTypes} from 'node:module'
import assert from 'node:assert/strict'
const root=process.argv[2]
const load=p=>readFileSync(join(root,'src',p+'.ts'),'utf8')
const url=s=>'data:text/javascript;base64,'+Buffer.from(stripTypeScriptTypes(s)).toString('base64')
const ai=await import(url(load('renderer/src/services/ai').replace("'../../../shared/settings'","'"+url(load('shared/settings'))+"'")))
const mem=await import(url(load('renderer/src/services/startup-memory')))
const labels=['I am tired','我很累','The file is missing','文件找不到','I am afraid of mistakes','我怕写错'].map(x=>[x,ai.classifyStuckReason(x)])
const merged=mem.mergeStartupSuggestions([{action:'h1'},{action:'h2'}],[{action:'new'}],[]).map(x=>x.action)
assert.deepEqual(merged,['h1','h2'])
assert.equal(labels.filter(([x,y])=>y==='task_understanding').length,3)
console.log(JSON.stringify({labels,merged},null,2))
