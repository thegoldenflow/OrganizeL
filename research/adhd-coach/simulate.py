"""Design sensitivity for a paired-task MRT, no participant data. Python 3.10+, numpy and scipy.
The unit of clustering is a person. Independent Bernoulli randomization p=.5 at each eligible A.
With independent loss, the analyzed contrast is the difference in observed arm means.
Multilevel sensitivity under outcome-related missingness is illustrative only.
"""
from pathlib import Path
import argparse,csv
import numpy as np
from scipy.stats import t

def summarize(n1,y1,n0,y0):
    # n1,... are counts per person with optional batch axes; last axis indexes persons.
    n1,y1,n0,y0=map(np.asarray,(n1,y1,n0,y0))
    g=((n1+n0)>0).sum(-1)
    N1=n1.sum(-1,keepdims=True)
    N0=n0.sum(-1,keepdims=True)
    if np.any((N1*N0==0)|(g[...,None]<3)):
        raise ValueError('Insufficient clusters or an empty arm')
    p1=y1.sum(-1,keepdims=True)/N1
    p0=y0.sum(-1,keepdims=True)/N0
    psi=(y1-n1*p1)/N1-(y0-n0*p0)/N0
    se=np.sqrt((psi**2).sum(-1)*g/(g-1))
    d=(p1-p0)[...,0]
    return d,se,t.ppf(.975,g-1)*se

def study(n,effect,reps,k,case,seed):
    rng=np.random.default_rng(seed)
    elig,obs,drop={'base':(.80,.85,.02),'loss':(.65,.75,.04),'mnar':(.80,.85,.02)}[case]
    rd=[];radius=[];usable=[];assigned=[]
    for offset in range(0,reps,100):
        shape=(min(100,reps-offset),n,k)
        intercept=rng.uniform(-.22,.22,size=shape[:2]+(1,))
        slope=rng.uniform(-.04,.04,size=intercept.shape)
        difficulty=rng.choice([-.05,.05],size=shape)
        drift=np.linspace(-.02,.02,k)
        alive=(rng.random(size=intercept.shape)<(1-drop)**np.arange(k))
        av=alive & (rng.random(shape)<elig)
        z=rng.random(shape)<.50
        p=.45+intercept+difficulty+drift+z*(effect+slope)
        if p.min()<=0 or p.max()>=1: raise ValueError('Probability outside (0,1)')
        y=rng.random(shape)<p
        # Under MNAR only, extra 30 pp nonobservation of failed self-generation outcomes.
        r=av & (rng.random(shape)<(obs-.30*(z & ~y) if case=='mnar' else obs))
        g1=r&z;g0=r&~z
        d,_,h=summarize(*(a.sum(-1) for a in [g1,g1&y,g0,g0&y]))
        rd.extend(d);radius.extend(h)
        usable.extend(r.sum((1,2))/n);assigned.extend(av.sum((1,2))/n)
    d,h=map(np.asarray,(rd,radius))
    reject=(abs(d)>h).mean()
    return dict(scenario=case,N=n,pairs=k,reps=reps,truth=effect,average_assigned=round(np.mean(assigned),3),
                average_observed=round(np.mean(usable),3),mean_RD=round(d.mean(),5),
                reject_H0=round(reject,4),MCSE=round(np.sqrt(reject*(1-reject)/reps),4),
                coverage=round(np.mean(abs(d-effect)<=h),4),seed=seed)

if __name__=='__main__':
    ap=argparse.ArgumentParser()
    ap.add_argument('--reps',type=int,default=3000)
    ap.add_argument('--pairs',type=int,default=10)
    ap.add_argument('--out',default='results/power.csv')
    args=ap.parse_args()
    configs=[('base',n,e) for n in [80,140,180,200,240,500,560] for e in [0,.05,.08,.10]]
    configs+=[('loss',n,.08) for n in [200,260,320]]+[('mnar',200,0.)]
    rows=[study(n,e,args.reps,args.pairs,c,271828+i) for i,(c,n,e) in enumerate(configs)]
    path=Path(args.out)
    path.parent.mkdir(exist_ok=True,parents=True)
    with path.open('w',newline='') as f:
        w=csv.DictWriter(f,fieldnames=list(rows[0]))
        w.writeheader();w.writerows(rows)
    print(path)
