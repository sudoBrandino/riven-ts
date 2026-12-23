import os,sys,json,time,struct,threading,random
PAGE=4096
base=bytes((i*131+17)&255 for i in range(PAGE))
def expect(fid,start,n):
    a=start//PAGE; b=(start+n-1)//PAGE
    s=b''.join(struct.pack('<QQ',fid,p)+base[16:] for p in range(a,b+1))
    return s[start-a*PAGE:start-a*PAGE+n]
class R:
    def __init__(s,path,fid): s.fd=os.open(path,os.O_RDONLY); s.fid=fid; s.size=os.fstat(s.fd).st_size; s.err=[]; s.bad=[]; s.lat=[]; s.n=0
    def read(s,off,n):
        n=min(n,s.size-off); t=time.time()
        try: d=os.pread(s.fd,n,off)
        except OSError as e: s.err.append((off,e.errno,round(time.time()-t,2))); s.lat.append(time.time()-t); return None
        s.lat.append(time.time()-t); s.n+=len(d)
        w=expect(s.fid,off,n)
        if d!=w: s.bad.append((off,n,len(d),'short' if d==w[:len(d)] else 'WRONG'))
        return d
    def rep(s): l=sorted(s.lat); return dict(reads=len(l),mb=round(s.n/1e6,1),errors=s.err[:6],nerr=len(s.err),bad=s.bad[:4],nbad=len(s.bad),max=round(l[-1],2) if l else 0,p99=round(l[int(len(l)*.99)],2) if l else 0)
a=json.loads(sys.argv[1]); k=a['kind']; out=[]
random.seed(a.get('seed',1))
def seq(r,start,end,bs=262144,bps=None):
    t0=time.time(); o=start
    while o<end:
        r.read(o,bs); o+=bs
        if bps:
            d=(o-start)/bps-(time.time()-t0)
            if d>0: time.sleep(d)
if k=='seq':
    r=R(a['path'],a['fid']); seq(r,a.get('start',0),min(a.get('end',r.size),r.size),a.get('bs',262144),a.get('bps')); out.append(r.rep())
elif k=='seek':
    r=R(a['path'],a['fid'])
    for _ in range(a['seeks']):
        o=random.randrange(0,r.size-4*2**20); 
        for i in range(a.get('run',8)): r.read(o+i*131072,131072)
    out.append(r.rep())
elif k=='two':  # two threads, one descriptor, far apart
    r=R(a['path'],a['fid']); half=r.size//2; L=a['len']
    ts=[threading.Thread(target=seq,args=(r,s,s+L,131072)) for s in (1<<20,half)]
    [t.start() for t in ts]; [t.join() for t in ts]; out.append(r.rep())
elif k=='tail':
    rs=[R(a['path'],a['fid']) for _ in range(a['n'])]
    ts=[threading.Thread(target=lambda r=r: seq(r,r.size-a['len'],r.size,65536)) for r in rs]
    [t.start() for t in ts]; [t.join() for t in ts]; out=[r.rep() for r in rs]
elif k=='pause':  # read, wait for a line on stdin, then continue
    r=R(a['path'],a['fid']); seq(r,0,a['first']); print('PAUSED',flush=True); sys.stdin.readline()
    seq(r,a.get('resume',a['first']),a.get('resume',a['first'])+a['len']); out.append(r.rep())
print(json.dumps(out))
