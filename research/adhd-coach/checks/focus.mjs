// Node 24. Read the pinned checkout. Rewrite only module resolution for the isolated tests.
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {stripTypeScriptTypes} from 'node:module'
import assert from 'node:assert/strict'
const root=process.argv[2]
const load=p=>stripTypeScriptTypes(readFileSync(join(root,'packages',p+'.ts'),'utf8'))
const url=s=>'data:text/javascript;base64,'+Buffer.from(s).toString('base64')
const shared=url(['adaptive-task','stuck','messages'].map(k=>load('shared-types/src/'+k)).join('\n'))
const isolated=async (pkg,f)=>import(url(load(pkg+'/src/'+f).replaceAll("'./config'","'"+url(load(pkg+'/src/config'))+"'").replaceAll("'@focusloop/shared-types'","'"+shared+"'")))
const {createInitialState,evaluateTimeBasedState,reduceState}=await isolated('learning-state','state-machine')
const {decideIntervention}=await isolated('intervention-policy','policy')
const at=ms=>new Date(1800000000000+ms).toISOString()
const state=createInitialState(at(0))
const tick=(ms,s=state)=>evaluateTimeBasedState(s,at(ms)).state
const ask={id:'h',sessionId:'s',at:at(45000),type:'HELP_REQUESTED',payload:{reason:'cannot-start'}}
const choose=(s,t,askNow=false,n=0)=>decideIntervention({engineState:s,now:at(t),currentTask:null,
  recentEvents:askNow?[ask]:[],shownInterventions:Array.from({length:n},(_,i)=>({id:String(i),sessionId:'s',action:'HINT',shownAt:at(44000)}))})
const event={id:'start',type:'TASK_STARTED',at:at(1000),sessionId:'s',payload:{taskId:'a'}}
const running=reduceState(state,event).state
const d={before45:tick(44999).state,at45:tick(45000).state,act45:choose(tick(45000),45000).action,
  ask11:choose(tick(45000),45000,true,11).action,ask12:choose(tick(45000),45000,true,12).action,
  reason12:choose(tick(45000),45000,true,12).reason.key,startedNoEdits:tick(90000,running).state,
  duplicate:reduceState(running,event).duplicate}
assert.deepEqual(d,{before45:'READY',at45:'INITIATION_FRICTION',act45:'MICRO_START',ask11:'MICRO_START',ask12:'NO_ACTION',reason12:'reason.budget',startedNoEdits:'FOCUSED',duplicate:true})
console.log(JSON.stringify(d,null,2))
