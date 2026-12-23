"""Check a trusted repository snapshot before running a probe. Newlines normalized."""
from pathlib import Path
import hashlib,sys,json
repo, checkout=sys.argv[1:]
row=next(r for r in json.loads(Path(__file__).resolve().parents[1].joinpath('source-lock.json').read_text()) if r['repo']==repo)
for name,expected in row['sha256_lf'].items():
    value=hashlib.sha256((Path(checkout)/name).read_text(encoding='utf-8').encode()).hexdigest()
    if value!=expected: raise SystemExit(f'Unexpected content in {name}, expected revision {row["commit"]}')
print('OK',repo,row['commit'],len(row['sha256_lf']),'files')
