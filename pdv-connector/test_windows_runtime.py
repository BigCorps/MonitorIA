import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
from test_control import fixture
from windows_vault import Vault
from firebird_connection import target_key
from supervisor import supervise

class VaultTests(unittest.TestCase):
    def test_atomic_storage_scope_and_restart(self):
        c,e,now=fixture()
        # Mock cryptographic boundary: this is a persistence test, not a DPAPI test.
        def protect(data): return b"mock:" + data[::-1]
        def unprotect(data): return data[5:][::-1]
        with tempfile.TemporaryDirectory() as directory:
            vault=Vault(directory,protect=protect,unprotect=unprotect)
            token="mtp_"+"a"*43
            vault.save_identity(c.scope,token)
            self.assertEqual(vault.identity(),(c.scope,token))
            with self.assertRaises(ValueError):
                vault.save_identity(c.scope,token)
            c.accept(e,now)
            target=target_key(c.config)
            vault.save_database_credentials(c.scope,"monitoria_read","test-password",target)
            self.assertEqual(vault.database_credentials(c.scope,target),("monitoria_read","test-password"))
            with self.assertRaises(ValueError):
                vault.database_credentials(c.scope,target+"different")
            with self.assertRaises(ValueError):
                vault.save_database_credentials(c.scope,"SYSDBA","test-password",target)
            vault.persist_control(c)
            restored=vault.restore_control()
            self.assertEqual(restored.revision,c.revision)
            self.assertFalse(restored.can_sync(now,credentials_present=True,adapter_ready=True))
            self.assertNotIn(b"test-password",(Path(directory)/"database.bin").read_bytes())

class SupervisorTests(unittest.TestCase):
    def test_retries_without_secret_and_stops(self):
        waits=[]
        reports=[]
        class Stop:
            def is_set(self): return False
            def wait(self,seconds):
                waits.append(seconds)
                return len(waits)==4
        calls=[]
        def cycle():
            calls.append(1)
            if len(calls)!=3: raise RuntimeError("private database path")
            return {"state":"cycle_complete"}
        supervise(cycle,Stop(),report=reports.append,poll=10,clock=lambda:0)
        self.assertEqual(waits,[10,20,10,10])
        self.assertEqual(reports[1],{"state":"retrying","failures":2})
        self.assertNotIn("private database path",str(reports))

if __name__=="__main__":
    unittest.main()
