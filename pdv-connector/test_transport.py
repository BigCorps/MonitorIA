import unittest
from transport import deliver_one, ModuleTransport
from module_runtime import ModuleStore, sync_once
from test_module import Reader, record

class DeliveryTests(unittest.TestCase):
    def test_acknowledgement_and_retry(self):
        store=ModuleStore(":memory:","syndata","1")
        try:
            sync_once(store,Reader([record()],"one"),{"1"},authorized=True)
            pending=store.pending()
            class Remote:
                def __init__(self): self.calls=0; self.valid=False
                def ingest(self,cfg,revision,receipt):
                    self.calls+=1
                    return {"ok":True,"saleId":receipt["saleId"],"revision":revision if self.valid else revision+1}
            remote=Remote()
            self.assertFalse(deliver_one(store,remote,1,authorized=False))
            self.assertEqual(remote.calls,0)
            with self.assertRaises(RuntimeError):
                deliver_one(store,remote,1,authorized=True)
            self.assertEqual(store.pending(),pending)
            remote.valid=True
            self.assertTrue(deliver_one(store,remote,1,authorized=True))
            self.assertIsNone(store.pending())
        finally:
            store.close()

    def test_reject_unapproved_transport(self):
        token="mtp_"+"a"*43
        for url in ("http://monitoria.cam","https://evil.example","https://monitoria.cam@evil.example","https://monitoria.cam/api"):
            with self.assertRaises(ValueError):
                ModuleTransport(url,token)
        with self.assertRaises(ValueError):
            ModuleTransport("https://monitoria.cam","camera-token")

if __name__=="__main__":
    unittest.main()
