"""Small executable contract, NOT for live enrollment. Python 3.10+. Durations in ms, plan times Unix seconds."""
import sqlite3,random,math
from pathlib import Path
SCHEMA=Path(__file__).with_name('ledger.sql').read_text()
def db(path=':memory:'):
    c=sqlite3.connect(path)
    c.row_factory=sqlite3.Row
    c.executescript(SCHEMA)
    return c

def allocate(c,key,block_reason=None,rng=None):
    # Plan must have been committed before this call. The same study/person/pair has one assignment.
    with c:
        c.execute('BEGIN IMMEDIATE')
        query='SELECT * FROM decision WHERE study=? AND person=? AND pair=?'
        old=c.execute(query,key).fetchone()
        if old: return dict(old)
        if block_reason is not None:
            if not block_reason: raise ValueError('Specify reason')
            fields=('INELIGIBLE',block_reason,'m1.v1',None,None,None)
        else:
            u=(rng or random.SystemRandom()).random()
            fields=('RANDOMIZED','eligible','m1.v1','self' if u<.5 else 'direct',.5,u)
        c.execute('INSERT INTO decision VALUES (?,?,?,?,?,?,?,?,?)',(*key,*fields))
        return dict(c.execute(query,key).fetchone())

def log(c,key,phase,nonce,ms,kind):
    with c:
        args=(*key,phase,nonce,ms,kind)
        try:
            c.execute('INSERT INTO event VALUES(?,?,?,?,?,?,?)',args)
        except sqlite3.IntegrityError:
            old=c.execute('SELECT * FROM event WHERE study=? AND person=? AND nonce=?',(*key[:2],nonce)).fetchone()
            if old is None or tuple(old)!=args: raise
            return 'duplicate'
    return 'recorded'

def classify(rows,phase,horizon=300000):
    """A = any valid human edit. B = valid before on-demand help or coach exposure.
    A complete audit is required. Full-window loss is left missing in this conservative contract.
    Concurrent help and edit are counted as help-first. Arrival order is irrelevant.
    """
    times={}
    for r in rows:
        if r['phase']==phase:
            times[r['kind']]=min(times.get(r['kind'],math.inf),r['ms'])
    if 'gap' in times or not horizon<=times.get('window_ok',-1)<math.inf:
        return dict(any_start=None,independent=None,why='missing')
    edit=times.get('human_edit_valid',math.inf)
    help_at=min(times.get('help_requested',math.inf),times.get('display_ack',math.inf))
    any_start=int(edit<=horizon)
    return dict(any_start=any_start,independent=int(any_start and edit<help_at),
        why='late_or_none' if not any_start else 'before_help' if edit<help_at else 'with_help')

def route(phase,requested,paused,budget,assigned=None,displayed=False):
    # Simplified delivery guard. Independent of randomization. 'requested' is an explicit user action.
    if requested: return 'manual_help'
    if paused or budget<=0 or phase!='A' or displayed: return 'quiet'
    return assigned if assigned in ('direct','self') else 'quiet'

def suggest(candidates,default='direct',delta=.05,eps=.02):
    """Shadow mode only. Inputs supplied by a separately fitted model, not inferred by this demo.
    Each row must specify whether it has overlap; bounds are JOINT one-sided lower bounds relative
    to default on A and B. delta/eps are illustrative. No ranking of unfinished/sparse records.
    """
    ref=candidates.get(default,{})
    if not ref.get('overlap') or not math.isfinite(ref.get('cost',math.nan)): return default
    ok=[]
    for action,x in candidates.items():
        if action==default or not x.get('overlap'): continue
        if not all(math.isfinite(x.get(k,math.nan)) for k in ['lbA','lbB','cost']): continue
        if x['lbA']>=-delta and (x['lbB']>eps or (x['lbB']>=-eps and x['cost']<ref['cost'])):
            ok.append((action,x))
    if not ok: return default
    better=[p for p in ok if p[1]['lbB']>eps]
    if better: return min(better,key=lambda it:(-it[1]['lbB'],it[1]['cost'],it[0]))[0]
    return min(ok,key=lambda it:(it[1]['cost'],it[0]))[0]
