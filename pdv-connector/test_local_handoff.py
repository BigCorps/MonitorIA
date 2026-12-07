import json
import tempfile
import unittest
from local_handoff import accept_identity, parse_identity, serialize_identity
from windows_vault import Vault
from test_control import fixture

class LocalHandoffTests(unittest.TestCase):
    def test_only_scoped_module_identity_is_persisted_and_retry_is_safe(self):
        c,_,_=fixture()
        token="mtp_"+"a"*43
        payload=serialize_identity(c.scope,token)
        with tempfile.TemporaryDirectory() as directory:
            v=Vault(directory,protect=lambda b:b[::-1],unprotect=lambda b:b[::-1])
            self.assertEqual(accept_identity(v,payload),b"OK")
            self.assertEqual(accept_identity(v,payload),b"OK")
            self.assertEqual(v.identity(),(c.scope,token))
            with self.assertRaises(ValueError):
                accept_identity(v,serialize_identity(c.scope,"mtp_"+"b"*43))
            self.assertEqual(v.identity(),(c.scope,token))
    def test_no_camera_token_or_extra_fields(self):
        c,_,_=fixture()
        data=json.loads(serialize_identity(c.scope,"mtp_"+"a"*43))
        for bad in [{**data,"agentToken":"secret"},{**data,"credential":"camera-token"},
                    {**data,"scope":{**data["scope"],"siteId":"invalid"}}]:
            with self.assertRaises(ValueError):parse_identity(json.dumps(bad).encode())
        with self.assertRaises(ValueError):parse_identity(b"x"*4097)
if __name__=="__main__":unittest.main()
