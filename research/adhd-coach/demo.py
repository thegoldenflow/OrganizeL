"""Synthetic contract example with complete ascertainment, used by verify.R. No human data."""
from core import db,allocate,log,classify,route
from simulate import summarize
from pathlib import Path
import random,csv,json
import numpy as np
c=db()
rng=random.Random(3349)
out=Path('results');out.mkdir(exist_ok=True)
rows=[]
for person in range(100):
    shift=rng.uniform(-.15,.15)
    for pair in range(1,11):
        key=('m1',f'u{person:03}',pair)
        start=1800000000+pair*2*86400
        with c: c.execute('INSERT INTO plan VALUES(?,?,?,?,?,?,?)',(*key,f'a{pair}',f'b{pair}',start,start+86400))
        d=allocate(c,key,rng=rng)
        a=int(d['action']=='self')
        delivery=route('A',False,False,1,d['action'])
        assert delivery==d['action']
        # Synthetic outcome model only. Opposite signs are deliberately injected for diagnostics.
        for phase in ['A','B']:
            def write(kind,ms):
                log(c,key,phase,f'{pair}_{phase}_{kind}',ms,kind)
            if phase=='A':
                write('display_ack' if rng.random()<.95 else 'display_failed',100)
                if rng.random()<.66+shift-.04*a: write('human_edit_valid',rng.randint(500,290000))
            else:
                assert route('B',False,False,1,d['action'])=='quiet'
                if rng.random()<.45+shift+.08*a: write('human_edit_valid',rng.randint(500,290000))
                elif rng.random()<.3:
                    write('help_requested',60000)
                    if rng.random()<.6: write('human_edit_valid',180000)
            write('window_ok',300000)
        events=c.execute('SELECT * FROM event WHERE study=? AND person=? AND pair=?',key).fetchall()
        ya=classify(events,'A');yb=classify(events,'B')
        rows.append(dict(person=key[1],pair=pair,z=a,prob=d['p_self'],a_any=ya['any_start'],
            b_ind=yb['independent'],b_any=yb['any_start'],exposed=int(any(e['kind']=='display_ack' for e in events))))
with (out/'synthetic.csv').open('w',newline='') as f:
    w=csv.DictWriter(f,fieldnames=rows[0]);w.writeheader();w.writerows(rows)
def estimate(col):
    by=np.zeros((4,100))
    for row in rows:
        i=int(row['person'][1:])
        j=0 if row['z'] else 2
        by[j,i]+=1
        by[j+1,i]+=row[col]
    d,se,h=map(float,summarize(*by))
    x=by.sum(1)
    return {'self':x[1]/x[0],'direct':x[3]/x[2],'rd':d,'ci95':[d-h,d+h],'rr':(x[1]/x[0])/(x[3]/x[2])}
result={col:estimate(col) for col in ['a_any','b_ind','b_any']}
assert len(rows)==1000 and sum(x['exposed'] for x in rows)<1000
assert all(x['b_ind']<=x['b_any'] for x in rows)
(out/'synthetic_summary.json').write_text(json.dumps(result,indent=2))
print(json.dumps(result,indent=2))
