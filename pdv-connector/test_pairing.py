import unittest
from pairing import PairingFlow
from test_control import fixture

class Vault:
    def __init__(self):
        self.identity = None
    def has_identity(self):
        return self.identity is not None
    def save_identity(self, scope, credential):
        self.identity = (scope, credential)

class Transport:
    def __init__(self, receipt):
        self.receipt = receipt
        self.requests = []
    def redeem(self, request):
        self.requests.append(request)
        return self.receipt

class PairTests(unittest.TestCase):
    def test_code_only(self):
        _,e,_=fixture()
        t=Transport({"scope":e["scope"],"credential":"x"*48})
        v=Vault()
        flow=PairingFlow(t,v)
        result=flow.pair("ABCD-1234")
        self.assertEqual(t.requests,[{"code":"ABCD-1234"}])
        self.assertEqual(result["state"],"waiting_configuration")
        self.assertNotIn("credential",result)
        self.assertTrue(v.has_identity())
        with self.assertRaises(ValueError): flow.pair("ABCD-1234")
        self.assertEqual(len(t.requests),1)
    def test_invalid_code_no_network(self):
        t=Transport({})
        with self.assertRaises(ValueError): PairingFlow(t,Vault()).pair("bad")
        self.assertEqual(t.requests,[])
    def test_malformed_receipt_no_identity(self):
        _,e,_=fixture()
        v=Vault()
        t=Transport({"scope":e["scope"],"credential":"x"})
        with self.assertRaises(ValueError): PairingFlow(t,v).pair("ABCD-1234")
        self.assertFalse(v.has_identity())

if __name__ == "__main__":
    unittest.main()
