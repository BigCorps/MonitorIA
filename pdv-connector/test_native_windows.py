"""Windows-only native smoke tests. No client, no backend, no ERP writes."""
import os
import sys
import tempfile
import unittest
from pathlib import Path
from threading import Event
from windows_vault import dpapi
from windows_job import run_bounded

@unittest.skipUnless(os.name=="nt","native Windows required")
class NativeWindowsTests(unittest.TestCase):
    def test_dpapi_actual_roundtrip_and_tamper(self):
        original=b"synthetic-pdv-credential"
        protected=dpapi(original)
        self.assertNotEqual(protected,original)
        self.assertEqual(dpapi(protected,True),original)
        damaged=bytearray(protected)
        damaged[-1]^=1
        with self.assertRaises(OSError):dpapi(bytes(damaged),True)

    def test_child_receives_permit_and_payload(self):
        with tempfile.TemporaryDirectory() as tmp:
            script=Path(tmp)/"child.py"
            script.write_text("import sys\nraise SystemExit(0 if sys.stdin.buffer.read()==b'1fixture' else 3)\n",encoding="utf8")
            self.assertEqual(run_bounded([sys.executable,str(script)],payload=b"fixture"),0)

    def test_job_timeout_terminates_only_child(self):
        import subprocess
        with tempfile.TemporaryDirectory() as tmp:
            script=Path(tmp)/"child.py"
            script.write_text("import sys,time\nsys.stdin.buffer.read(1)\ntime.sleep(120)\n",encoding="utf8")
            with self.assertRaises(subprocess.TimeoutExpired):
                run_bounded([sys.executable,str(script)],timeout=10)

    def test_stop_interrupts_child(self):
        stop=Event()
        stop.set()
        self.assertEqual(run_bounded([sys.executable,"-c","import time;time.sleep(120)"],stop=stop),2)

if __name__=="__main__":unittest.main()
