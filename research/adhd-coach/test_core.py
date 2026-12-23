from core import allocate,db,log,classify,route,suggest
import unittest,sqlite3,random
class Check(unittest.TestCase):
    def setUp(self):
        self.c=db()
        self.k=('m1','u',1)
        with self.c: self.c.execute('INSERT INTO plan VALUES(?,?,?,?,?,?,?)',(*self.k,'cv01','cv02',1800000000,1800086400))
    def tearDown(self): self.c.close()
    def test_assignment(self):
        a=allocate(self.c,self.k,rng=random.Random(1))
        self.assertEqual(a['action'],'self')
        self.assertEqual(allocate(self.c,self.k,'busy'),a)
        with self.assertRaises(sqlite3.IntegrityError): self.c.execute("UPDATE decision SET action='direct'")
    def test_ineligible(self):
        d=allocate(self.c,self.k,'paused')
        self.assertIsNone(d['action']);self.assertIsNone(d['p_self'])
    def test_pair_fk(self):
        with self.assertRaises(sqlite3.IntegrityError):allocate(self.c,('m1','x',1))
    def test_event_dedup(self):
        allocate(self.c,self.k)
        a=(self.c,self.k,'B','1',1,'open')
        log(*a);self.assertEqual(log(*a),'duplicate')
        with self.assertRaises(sqlite3.IntegrityError):log(*a[:-1],'resume')
    def sample(self,*seq):
        rows=[dict(ms=m,kind=k,phase='B') for m,k in seq]
        return classify(rows,'B')
    def test_normal(self):
        self.assertEqual(self.sample((300000,'window_ok'),(300000,'human_edit_valid'))['independent'],1)
        self.assertEqual(self.sample((300000,'window_ok'),(300001,'human_edit_valid'))['any_start'],0)
    def test_no_edit(self):
        self.assertEqual(self.sample((300000,'window_ok'),(1,'open'),(2,'machine_paste'))['any_start'],0)
    def test_missing(self):
        self.assertIsNone(self.sample((100,'open'))['any_start'])
        self.assertIsNone(self.sample((200,'gap'),(300000,'window_ok'))['any_start'])
    def test_help(self):
        for h in [1,100,101]:
            y=self.sample((100,'human_edit_valid'),(h,'help_requested'),(300000,'window_ok'))
            self.assertEqual((y['independent'],y['any_start']),(int(h>100),1))
    def test_route(self):
        self.assertEqual(route('B',True,True,0),'manual_help')
        self.assertEqual(route('B',False,False,1,'self'),'quiet')
        self.assertEqual(route('A',False,True,1,'direct'),'quiet')
        self.assertEqual(route('A',False,False,1,'direct',True),'quiet')
    def test_policy(self):
        x={'direct':dict(overlap=True,cost=2),'self':dict(overlap=True,cost=2,lbA=-.06,lbB=.1)}
        self.assertEqual(suggest(x),'direct')
        x['self']['lbA']=-.04
        self.assertEqual(suggest(x),'self')
        x['self']['overlap']=False
        self.assertEqual(suggest(x),'direct')
        x['self'].update(overlap=True,lbB=0,cost=1)
        self.assertEqual(suggest(x),'self')
if __name__=='__main__':unittest.main()
