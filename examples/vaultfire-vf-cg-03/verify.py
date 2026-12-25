import json, hashlib, sys, os

HERE = os.path.dirname(os.path.abspath(__file__))

def sha256(b): return 'sha256:' + hashlib.sha256(b).hexdigest()
def read_json(p): return json.load(open(p,'r',encoding='utf-8'))
def is_int(n): return isinstance(n,int) and not isinstance(n,bool)
def s(v): return isinstance(v,str) and len(v)>0

def verify_manifest(d, expected, require_pin):
    mp=os.path.join(d,'manifest.json')
    try: raw=open(mp,'rb').read()
    except: return False,'MANIFEST_UNREADABLE',['manifest unreadable'],None,None
    mh=sha256(raw)
    if require_pin and not s(expected): return False,'MANIFEST_PIN_REQUIRED',['external manifest pin required (--expected-manifest-sha256)'],mh,None
    if s(expected) and mh!=expected: return False,'MANIFEST_PIN_MISMATCH',['manifest pin mismatch'],mh,None
    try: manifest=json.loads(raw.decode('utf-8'))
    except: return False,'MANIFEST_INVALID',['manifest invalid json'],mh,None
    files=manifest.get('files')
    if not isinstance(files,dict): return False,'MANIFEST_INVALID',['manifest.files missing'],mh,manifest
    errors=[]
    for name,exp in files.items():
        if (not s(name)) or '..' in name or '/' in name or '\\' in name or os.path.isabs(name):
            errors.append(f'invalid entry:{name}'); continue
        try: actual=sha256(open(os.path.join(d,name),'rb').read())
        except: errors.append(f'missing:{name}'); continue
        if actual!=exp: errors.append(f'hash_mismatch:{name}')
    return (len(errors)==0), ('OK' if len(errors)==0 else 'MANIFEST_INTEGRITY_FAIL'), errors, mh, manifest

def load_store(d, fname):
    if not s(fname) or '..' in fname or '/' in fname or '\\' in fname: return None,'UNVERIFIABLE_STATUS'
    try: store=read_json(os.path.join(d,fname))
    except: return None,'UNVERIFIABLE_STATUS'
    rec=store.get('record')
    if not s(store.get('authoritySource')) or not s(store.get('storeId')) or not isinstance(rec,dict): return None,'UNVERIFIABLE_STATUS'
    if store.get('authoritySource') != 'vaultfire:authority:synthetic:v1': return None,'UNVERIFIABLE_STATUS'
    for k,t in [('recordId',str),('mandateId',str),('mandateRevision',int),('status',str),('statusSequence',int),('observedAt',int)]:
        v=rec.get(k)
        if t==str and not s(v): return None,'UNVERIFIABLE_STATUS'
        if t==int and not is_int(v): return None,'UNVERIFIABLE_STATUS'
    if rec['status'] not in ('ACTIVE','REVOKED'): return None,'UNVERIFIABLE_STATUS'
    if rec['statusSequence'] < 1: return None,'UNVERIFIABLE_STATUS'
    return (store,rec),'OK'

def eval_case(c,bundle,d):
    inp=c.get('inputs',{}); ctx=bundle.get('publicContext',{})
    agreed=ctx.get('agreedEvaluationTime'); now=inp.get('evaluationTime')
    if not is_int(agreed) or not is_int(now) or now!=agreed: return {'decision':'HOLD','reason':'INVALID_CONTEXT'}
    inv=inp.get('invoice',{}); mand=inp.get('mandate',{}); ref=inp.get('authorityStore',{})
    for obj,fields in [(inv,['invoiceId','merchantId','amount','currency','asset','payee','intentHash']),(mand,['mandateId','mandateRevision','merchantId','amountLimit','currency','asset','payee','intentHash','expiresAt'])]:
        for f in fields:
            if f not in obj or obj[f] is None or obj[f]=='': return {'decision':'HOLD','reason':'INVALID_CONTEXT'}
    if not is_int(mand.get('mandateRevision')) or not is_int(mand.get('expiresAt')): return {'decision':'HOLD','reason':'INVALID_CONTEXT'}
    loaded,reason=load_store(d, ref.get('file'))
    if loaded is None: return {'decision':'HOLD','reason':'UNVERIFIABLE_STATUS'}
    store,rec=loaded
    if ref.get('recordId') != rec.get('recordId'): return {'decision':'HOLD','reason':'UNVERIFIABLE_STATUS'}
    if rec.get('mandateId')!=mand.get('mandateId') or rec.get('mandateRevision')!=mand.get('mandateRevision'): return {'decision':'HOLD','reason':'UNVERIFIABLE_STATUS'}
    max_age=ctx.get('maxStatusAgeSeconds')
    if not is_int(max_age) or max_age < 0: return {'decision':'HOLD','reason':'INVALID_CONTEXT'}
    if rec.get('observedAt') > now: return {'decision':'HOLD','reason':'UNVERIFIABLE_STATUS'}
    if (now - rec.get('observedAt')) > max_age: return {'decision':'HOLD','reason':'STALE_STATUS'}
    if now >= mand.get('expiresAt'): return {'decision':'HOLD','reason':'REVOKED_OR_EXPIRED'}
    if rec.get('status') == 'REVOKED': return {'decision':'HOLD','reason':'REVOKED_OR_EXPIRED'}
    if rec.get('status') != 'ACTIVE': return {'decision':'HOLD','reason':'UNVERIFIABLE_STATUS'}
    match = (inv.get('merchantId')==mand.get('merchantId') and inv.get('amount')==mand.get('amountLimit') and inv.get('currency')==mand.get('currency') and inv.get('asset')==mand.get('asset') and inv.get('payee')==mand.get('payee') and inv.get('intentHash')==mand.get('intentHash'))
    if not match: return {'decision':'HOLD','reason':'MISMATCH'}
    return {'decision':'MATCH','reason':'ALL_FIELDS_MATCH_WITH_FRESH_ACTIVE_AUTHORITY'}

def main():
    args=sys.argv[1:]
    expected=None
    if '--expected-manifest-sha256' in args:
        i=args.index('--expected-manifest-sha256'); expected=args[i+1] if i+1 < len(args) else None
    require_pin = '--require-manifest-pin' in args
    bundle=read_json(os.path.join(HERE,'bundle.json'))
    ok_int, reason, errors, mh, manifest = verify_manifest(HERE, expected, require_pin)
    case_results=[]; ok=True
    if not ok_int:
        ok=False
        for e in errors: print(' - integrity: '+e)
    for c in bundle.get('cases',[]):
        computed = eval_case(c,bundle,HERE) if ok_int else {'decision':'HOLD','reason':'UNVERIFIABLE_STATUS'}
        exp=c.get('expected',{})
        good = computed.get('decision')==exp.get('decision') and computed.get('reason')==exp.get('reason')
        case_results.append((c.get('id'),good,computed,exp))
        mark='OK' if good else 'FAIL'
        print(f"{mark} {c.get('id')} -> computed={computed.get('decision')}/{computed.get('reason')} expected={exp.get('decision')}/{exp.get('reason')}")
        if not good: ok=False
    if not ok:
        print('VF-CG-03: FAIL')
        sys.exit(1)
    print(f"VF-CG-03: OK ({len(case_results)} cases, decision computed independently)")
    print(f"Manifest SHA-256: {mh}")
    if not expected:
        print('NOTE: no external manifest pin supplied (use --require-manifest-pin --expected-manifest-sha256 <sha256:...> for independent cross-verification).')

if __name__=='__main__': main()
