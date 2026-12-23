"""Isolated reproducibility probes only. DB, Flask and clock replaced. Use a trusted pinned checkout."""
import sys, types, runpy, io, contextlib, random, copy, json
from pathlib import Path
import numpy as np
import pandas as pd
root=Path(sys.argv[1])
base=root/'apps/learning_methods'
def stub(name, **members):
    sys.modules[name]=types.ModuleType(name)
    vars(sys.modules[name]).update(members)
stub('apps.api.codes',StatusCode=types.SimpleNamespace(SUCCESS=types.SimpleNamespace(value='SUCCESS')))
stub('apps.api.models',Decision=None)
stub('apps.api.util',time_8601=lambda:'2026-12-23T00:00:00Z')
stub('apps.learning_methods.LearningMethodBase',LearningMethodBase=runpy.run_path(str(base/'LearningMethodBase.py'))['LearningMethodBase'])
TS=runpy.run_path(str(base/'ThompsonSampling.py'))['ThompsonSampling']
f=runpy.run_path(str(root/'tests/test_cases.py'))
try:
    TS(config=copy.deepcopy(f['hs1']))
except KeyError as e:
    missing=str(e)
else:
    missing=None
for case in ('hs1','hs2_binary_tailoring_continuous_not_tailoring'):
    ms=f[case]['model_settings']
    for suffix in ('degree_of_freedom','scale'):
        ms['error_'+suffix]=ms.pop('noise_'+suffix)
def init(mu):
    cfg=copy.deepcopy(f['hs1'])
    cfg['model_settings']['treatment_prior_mean']=str(mu)
    return TS(config=cfg)
def getp(model,invalid=False):
    x=copy.deepcopy(f['hs1_state_data'])
    if invalid: x['Location_validation_status_code']=['FAILED']
    with contextlib.redirect_stdout(io.StringIO()):
        return float(model.decision('u','2026-12-23T00:00:00Z',None,pd.DataFrame(x))[1])
random.seed(312)
a=init(0.13)
rows=pd.DataFrame(f['hs1_update_rows'])
def update(m,d):
    t,S,df,scale=m.update_parameters(d)
    return dict(df=float(df),max_abs_theta_change=float(np.abs(m._theta_mu_ini-t).max()))
scalar=update(a,rows)
rows['Location_validation_status_code']=rows['Location_validation_status_code'].apply(lambda v:[v])
wrapped=update(a,rows)
cfg=f['hs2_binary_tailoring_continuous_not_tailoring']
m=TS(config=cfg)
data=pd.DataFrame(f['hs2_update_rows'][:1])
for k in m._feature_name_list:
    data[k+'_validation_status_code']=[['SUCCESS']]
seen=[]
def capture(x,action,pi):
    seen.append(x.ravel().tolist())
    return TS.reward_model(m,x,action,pi)
m.reward_model=capture
update(m,data)
target=(data[m._feature_name_list].values.ravel()-m._state_med.ravel())/m._state_half_range.ravel()
out={'unmodified_fixture_missing':missing,'initial_df':float(a._L_ini),'n_rows':len(rows),'scalar_validation':scalar,'list_validation':wrapped,
     'pi_mean_0.13':getp(a),'pi_mean_0.80':getp(init(0.8)),'pi_invalid_input':getp(a,True),
     'update_two_features':seen[0],'per_feature_expected':target.tolist()}
print(json.dumps(out,indent=2))
assert scalar['df']==a._L_ini and wrapped['df']==a._L_ini+len(rows)
assert getp(a)==getp(init(0.8)) and getp(a,True)==a._lower_clip
assert not np.allclose(seen[0],target)
