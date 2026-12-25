// Node 22+, offline. Source coverage and test receipts are separate checks.
import { readFileSync, realpathSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { dirname, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'
import assert from 'node:assert/strict'

const here = dirname(fileURLToPath(import.meta.url))
const read = path => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')
const digest = s => createHash('sha256').update(s).digest('hex')
// Immutable inventory. Update only with explicit review of the corresponding behavior diff.
const locks = {
  v1: 'cae30622bdf23755bac86945bbacf6f81c89aebb855a1e3f0304386744a4e1a0',
  v2: 'fe10dfd4f2eac886c83fa985bd908b702afa52236dcc935864eb7eeacc6cc255',
  matrix: '529ed06f551364419a68cd15de788656e2b07bc3414d383c320ddd3589ae5f29',
  priority: '64e9730a067de7d469f4072dcfbfb67cbb5e0d031a81f4a97fb387568253ed4c'
}
const priority = 'B01 B08 B09 C16 E01 F04 F09 G01 G04 G06 G07 G09 H08 J01 K03 K06 L04 L05 L10'
const added = 'E01 E03 E04 E05 F07 F08 F09 H12 H13 H14 H15 H16 I05 I06 I07 L09 L10 L11 L12'
const groupSizes = [11, 10, 17, 12, 5, 10, 9, 16, 7, 9, 10, 13, 4]
const all = groupSizes.flatMap((n, i) => Array.from({length:n}, (_, k) =>
  String.fromCharCode(65+i) + String(k+1).padStart(2, '0')))
const sorted = list => [...list].sort().join(' ')
const nonempty = s => typeof s === 'string' && s.trim().length > 0
const unique = (list, key, label) => {
  const m = new Map()
  for (const x of list) {
    const id = x[key]
    assert(nonempty(id) && !m.has(id), label+' duplicate or invalid: '+id)
    m.set(id, x)
  }
  return m
}
export function inputs(v2Path) {
  return {
    v1: read(resolve(here,'OrganizeL-V1-Features.md')),
    matrix: read(resolve(here,'acceptance-133.md')),
    priority: read(resolve(here,'priority-19.md')),
    ...(v2Path ? {v2:read(v2Path)} : {})
  }
}
function checkInventory(text, role, rows) {
  const found = []
  for (const l of text.split('\n').filter(s=>/^\| [A-M]\d\d /.test(s))) {
    const [title, desc, tag, test] = l.split('|').slice(1,-1).map(s=>s.trim())
    const [,id,name] = title.match(/^(\w{3}) \*\*(.+)\*\*$/) ?? []
    const r = rows.get(id)
    assert(r && r.name===name && r.condition===test, role+' name/test mismatch '+title)
    assert.equal(tag.includes('优先核对'),r.focus,id+' priority flag')
    if (role==='v2') {
      assert.equal(desc.includes('**V2 主线**'),r.origins.includes('V2'),id+' main')
      assert.equal(desc.includes('**分支'),r.origins.includes('EXT'),id+' extension')
    }
    found.push(id)
  }
  const expected = [...rows.values()].filter(r=>role==='v1'
    ? r.origins.includes('V1') : r.origins.some(s=>s!=='V1'))
  assert.equal(sorted(found),sorted(expected.map(r=>r.id)),role+' inventory mismatch')
}
export function audit(files) {
  const entries = files.matrix.split('\n').filter(s=>/^\| [A-M]\d\d /.test(s)).map(l=>{
    const fields = l.split('|').slice(1,-1).map(s=>s.trim())
    assert(fields.length===7 && fields.every(nonempty),'invalid row: '+l)
    const [id,name,src,phase,place,condition,flag] = fields
    assert(/^(V1|V2|EXT|V1\/V2|V1\/EXT|V2\/EXT|V1\/V2\/EXT)$/.test(src),id+' sources')
    assert(/^P[1-7]$/.test(phase) && ['常规','重点'].includes(flag),id+' phase/priority')
    return {id,name,phase,place,condition,origins:src.split('/'),focus:flag==='重点'}
  })
  const rows = unique(entries,'id','inventory')
  assert.equal(sorted(rows.keys()),sorted(all),'changed or missing feature IDs')
  const ids = f => sorted(entries.filter(f).map(r=>r.id))
  const count = f => entries.filter(f).length
  const has = key => r => r.origins.includes(key)
  const one=has('V1'), main=has('V2'), ext=has('EXT'), two=r=>main(r)||ext(r)
  assert.equal(ids(r=>r.focus),priority,'priority set')
  assert.equal(ids(r=>ext(r)&&!main(r)),added,'extension-only set inside V2')
  assert.equal(ids(r=>ext(r)&&!main(r)&&r.focus),'E01 F09 L10','intersection')
  assert.deepEqual([count(one),count(main),count(ext),count(two),count(r=>one(r)&&two(r)),
    count(r=>main(r)&&ext(r))],[67,67,29,86,20,10],'origin counts')
  assert.deepEqual(Array.from({length:7},(_,i)=>count(r=>r.phase==='P'+(i+1))),
    [10,53,17,11,15,22,5],'phase assignments')
  const sections = files.priority.split(/^### /m).slice(1)
  const documented = sections.map(s=>{
    const [,id,name] = s.match(/^([A-M]\d\d) (.+)/) ?? []
    assert(rows.get(id)?.name===name && id,'invalid priority heading')
    for (const k of ['处理','EDGE','BACKOUT']) {
      const steps = s.split('\n').filter(l=>l.startsWith('- **'+k+'**'))
      assert(steps.length===1 && steps[0].length>=24,id+' missing '+k)
    }
    return id
  })
  assert.equal(sorted(documented),priority,'missing priority scenarios')
  checkInventory(files.v1,'v1',rows)
  if ('v2' in files) checkInventory(files.v2,'v2',rows)
  for (const [key,text] of Object.entries(files)) {
    assert.equal(digest(text),locks[key],key+' changed; review the baseline diff before updating locks')
  }
  const cases = entries.flatMap(r=>[...r.origins,...(r.focus?['EDGE','BACKOUT']:[])]
    .map(facet=>r.id+'.'+facet))
  assert(cases.length===201 && new Set(cases).size===201,'case coverage')
  return cases
}
export function template(cases) {
  return {schema:1,revision:'',cases:cases.map(id=>({id,status:'pending',test:'',file:''}))}
}
// A report is only evidence of a run when it matches the candidate and its per-test results.
// Authentication of the producer and independent review belong to the release process.
export function verify(cases, report, head, loadArtifact) {
  assert(/^[a-f0-9]{40}$/.test(head) && report.revision===head,'wrong candidate revision')
  assert(report.schema===1 && Array.isArray(report.cases),'invalid report schema')
  const items=unique(report.cases,'id','report')
  assert.equal(sorted(items.keys()),sorted(cases),'missing or unexpected cases')
  const proof=new Map()
  for (const id of cases) {
    const item=items.get(id)
    assert(item.status==='passed' && nonempty(item.test) && nonempty(item.file),id+' not passed or missing proof')
    if (!proof.has(item.file)) {
      const log=loadArtifact(item.file)
      assert(log.revision===head && Array.isArray(log.results),item.file+' stale or invalid')
      proof.set(item.file,unique(log.results,'id','artifact'))
    }
    const result=proof.get(item.file).get(id)
    assert(result && result.test===item.test && result.status==='passed' && nonempty(result.observed),
      id+' result missing, failed or mismatched')
  }
}
function main() {
  const {values:args} = parseArgs({options:{
    v2:{type:'string'},template:{type:'boolean'},release:{type:'string'}
  }})
  assert(!('v2' in args) || nonempty(args.v2),'--v2 requires a file')
  assert(!('release' in args) || (nonempty(args.release)&&args.v2&&!args.template),
    '--release requires an evidence JSON file and --v2, and cannot use --template')
  const cases=audit(inputs(args.v2))
  if (args.template) return console.log(JSON.stringify(template(cases),null,2))
  console.log('Inventory OK: 133 IDs, 163 source checks, 19 priority items, 19 V2 additions, overlap 3.')
  console.log(args.v2?'Both inventories verified.':'V1 and frozen matrix verified. V2 file not supplied.')
  if (!args.release) return console.log('Planning check only. Product behavior has NOT been verified.')
  const head=execFileSync('git',['rev-parse','HEAD'],{cwd:here,encoding:'utf8'}).trim()
  const root=dirname(realpathSync(args.release))
  verify(cases,JSON.parse(read(args.release)),head,file=>{
    assert(/^[\w.-]+(?:\/[\w.-]+)*\.json$/.test(file) && !file.split('/').includes('..'),'invalid evidence path')
    const path=realpathSync(resolve(root,file))
    assert(path.startsWith(root+sep),'artifact outside evidence directory')
    return JSON.parse(read(path))
  })
  console.log('Receipts OK: 201/201 for '+head+'. Review the actual tests, privacy and rollback before release.')
}
if (process.argv[1] && realpathSync(process.argv[1])===fileURLToPath(import.meta.url)) {
  try { main() } catch(e) { console.error(e.message); process.exitCode=1 }
}
