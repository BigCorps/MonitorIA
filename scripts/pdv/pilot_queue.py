"""Durable LOCAL pilot spool. SQLite single host; not a distributed/cloud queue.
No network requests. All stored manifests/evidence remain private on the operator PC.
"""
import argparse
import hashlib
import json
import os
import signal
import sqlite3
import subprocess
import time
import uuid
from datetime import datetime
from pathlib import Path

LEASE_SECONDS = 150
RUN_SECONDS = 120
MAX_ATTEMPTS = 3

def connect(path):
    os.umask(0o077)
    db = sqlite3.connect(path, timeout=10, isolation_level=None)
    db.row_factory = sqlite3.Row
    db.execute('PRAGMA journal_mode=WAL')
    db.execute('PRAGMA synchronous=FULL')
    db.execute('''CREATE TABLE IF NOT EXISTS jobs (
      org TEXT NOT NULL, job TEXT NOT NULL, session TEXT NOT NULL,
      digest TEXT NOT NULL, manifest TEXT NOT NULL, deadline REAL NOT NULL,
      state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
      fence TEXT, lease REAL, next_at REAL NOT NULL DEFAULT 0,
      result TEXT, elapsed_ms REAL NOT NULL DEFAULT 0,
      PRIMARY KEY(org,job))''')
    return db

def enqueue(db, job, raw):
    if len(raw) > 2 * 1024 * 1024:
        raise ValueError('manifest_limit')
    # Validate strict, shared schema BEFORE storing anything, including accidental secrets.
    try:
        validated = subprocess.run(['node','--import','tsx','scripts/pdv/validate.ts'],input=raw,
                                   stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,
                                   timeout=10,cwd=Path(__file__).resolve().parents[2])
        if validated.returncode != 0 or len(validated.stdout) > 2 * 1024 * 1024:
            raise ValueError('manifest_invalid')
        data = json.loads(validated.stdout)
    except (subprocess.TimeoutExpired,OSError):
        raise ValueError('manifest_invalid')
    # Full schema is applied again by the pipeline before reading evidence.
    if not isinstance(data, dict):
        raise ValueError('manifest_shape')
    clips = data.get('clips', [])
    if not isinstance(clips, list) or len(clips) > 12 or any(not isinstance(c, dict) or not isinstance(c.get('assetId'), str) for c in clips):
        raise ValueError('clips_shape')
    org, session = data['organizationId'], data['sessionId']
    uuid.UUID(org); uuid.UUID(session)
    if not job or len(job) > 120:
        raise ValueError('job_id')
    deadline = datetime.fromisoformat(data['deadline'].replace('Z', '+00:00'))
    if deadline.tzinfo is None or not time.time() < deadline.timestamp() <= time.time() + 86400:
        raise ValueError('deadline')
    if len(raw) > 2 * 1024 * 1024:
        raise ValueError('manifest_limit')
    canonical = json.dumps(data, sort_keys=True, separators=(',', ':'))
    digest = hashlib.sha256(canonical.encode()).hexdigest()
    db.execute('BEGIN IMMEDIATE')
    try:
        existing = db.execute('SELECT digest FROM jobs WHERE org=? AND job=?', (org,job)).fetchone()
        if existing:
            if existing['digest'] != digest:
                raise ValueError('idempotency_conflict')
        else:
            count = db.execute("SELECT count(*) FROM jobs WHERE state IN ('queued','running')").fetchone()[0]
            if count >= 100:
                raise ValueError('queue_limit')
            db.execute('INSERT INTO jobs(org,job,session,digest,manifest,deadline,state) VALUES(?,?,?,?,?,?,?)',
                       (org,job,session,digest,canonical,deadline.timestamp(),'queued'))
        db.execute('COMMIT')
    except Exception:
        db.execute('ROLLBACK'); raise
    return digest

def terminal_result(row, reason):
    try:
        data = json.loads(row['manifest'])
    except (ValueError,TypeError):
        data = {}
    if not isinstance(data, dict):
        data = {}
    clips = data.get('clips', [])
    if not isinstance(clips, list):
        clips = []
    evidence = [c['assetId'] for c in clips if isinstance(c, dict) and isinstance(c.get('assetId'), str)][:12]
    return {'version':1,'organizationId':data.get('organizationId'),'sessionId':data.get('sessionId'),
            'cameraId':data.get('cameraId'),'zoneId':data.get('zoneId'),'branchId':data.get('branchId'),
            'terminalId':data.get('terminalId'),'evidenceIds':evidence,
            'status':'inconclusive','validation':'experimental_not_homologated','skuIdentification':'none',
            'reason':reason,'metrics':{'frames':None,'providerCalls':0,'providerCostUsd':0,'computeCostUsd':None}}

def claim(db, now=None):
    now = time.time() if now is None else now
    db.execute('BEGIN IMMEDIATE')
    try:
        expired = db.execute("SELECT * FROM jobs WHERE deadline<=? AND state IN ('queued','running')",(now,)).fetchall()
        for row in expired:
            db.execute("UPDATE jobs SET state='inconclusive',result=?,fence=NULL WHERE org=? AND job=?",
                       (json.dumps(terminal_result(row,'deadline')),row['org'],row['job']))
        # Crashed processes cannot renew a lease. A timed-out subprocess is killed before the lease ends.
        db.execute("UPDATE jobs SET state='queued',fence=NULL WHERE state='running' AND lease<=?", (now,))
        if db.execute("SELECT 1 FROM jobs WHERE state='running'").fetchone():
            db.execute('COMMIT'); return None
        row = db.execute("SELECT * FROM jobs WHERE state='queued' AND next_at<=? ORDER BY deadline,org,job LIMIT 1",(now,)).fetchone()
        if row:
            spent = db.execute('SELECT sum(attempts) FROM jobs WHERE org=? AND session=?',(row['org'],row['session'])).fetchone()[0]
            if spent >= MAX_ATTEMPTS:
                db.execute("UPDATE jobs SET state='inconclusive',result=? WHERE org=? AND job=?",
                           (json.dumps(terminal_result(row,'session_budget')),row['org'],row['job']))
                row = None
            else:
                fence = str(uuid.uuid4())
                db.execute("UPDATE jobs SET state='running',attempts=attempts+1,fence=?,lease=? WHERE org=? AND job=?",
                           (fence,now+LEASE_SECONDS,row['org'],row['job']))
                row = dict(db.execute('SELECT * FROM jobs WHERE org=? AND job=?',(row['org'],row['job'])).fetchone())
        db.execute('COMMIT'); return row
    except Exception:
        db.execute('ROLLBACK'); raise

def finish(db, row, result, elapsed_ms, failed=False, now=None):
    now = time.time() if now is None else now
    state = 'queued' if failed and row['attempts'] < MAX_ATTEMPTS and now < row['deadline'] else 'inconclusive'
    # All current detector results are experimental/inconclusive. No promotion from subprocess output.
    if result.get('status') != 'inconclusive':
        result = terminal_result(row,'invalid_result'); state = 'inconclusive'
    return db.execute('''UPDATE jobs SET state=?,result=?,elapsed_ms=elapsed_ms+?,next_at=?,fence=NULL
      WHERE org=? AND job=? AND fence=? AND state='running' AND lease>? AND deadline>?''',
      (state,json.dumps(result),elapsed_ms,now + min(60,2 ** row['attempts']),row['org'],row['job'],row['fence'],now,now)).rowcount == 1

def work_once(db, model):
    row = claim(db)
    if not row:
        return False
    start = time.perf_counter()
    try:
        child = subprocess.Popen(['timeout','--signal=KILL',str(min(RUN_SECONDS,max(.1,row['deadline']-time.time())))+'s',
                                  'node','--import','tsx','scripts/pdv/process.ts',str(Path(model).resolve())],
                                 stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,start_new_session=True)
        try:
            stdout, _ = child.communicate(row['manifest'], timeout=min(RUN_SECONDS,max(.1,row['deadline']-time.time())))
        except subprocess.TimeoutExpired:
            try:
                os.killpg(child.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            child.communicate()
            raise
        completed = subprocess.CompletedProcess(child.args, child.returncode, stdout=stdout)
        if completed.returncode != 0 or len(completed.stdout) > 2 * 1024 * 1024:
            raise ValueError('worker_failed')
        result = json.loads(completed.stdout)
        finish(db,row,result,(time.perf_counter()-start)*1000)
    except (subprocess.TimeoutExpired,ValueError,OSError):
        finish(db,row,terminal_result(row,'processing_failed'),(time.perf_counter()-start)*1000,failed=True)
    return True

if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--db',required=True)
    sub = parser.add_subparsers(dest='command',required=True)
    put = sub.add_parser('enqueue'); put.add_argument('--job',required=True); put.add_argument('manifest')
    run = sub.add_parser('once'); run.add_argument('--model',required=True)
    report = sub.add_parser('report'); report.add_argument('--org',required=True); report.add_argument('--job',required=True)
    args = parser.parse_args()
    try:
        db = connect(args.db)
        if args.command == 'enqueue':
            print(enqueue(db,args.job,Path(args.manifest).read_text()))
        elif args.command == 'once':
            print(json.dumps({'processed':work_once(db,args.model)}))
        else:
            row = db.execute('SELECT state,attempts,result,elapsed_ms FROM jobs WHERE org=? AND job=?',(args.org,args.job)).fetchone()
            value = dict(row) if row else None
            if value:
                value['reservedComputeMs'] = value['attempts'] * RUN_SECONDS * 1000
                value['computeCostUsd'] = None
            print(json.dumps(value))
    except Exception:
        print('pdv_queue_failed',file=__import__('sys').stderr)
        raise SystemExit(1)
