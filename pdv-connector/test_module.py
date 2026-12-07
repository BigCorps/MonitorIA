import tempfile
import unittest
from pathlib import Path
from provider import builtins, Provider, Registry, Page, Record
from module_runtime import ModuleStore, sync_once
from agent_enrollment import attach_to_agent
from test_pairing import Vault
from test_control import fixture

class Reader:
    def __init__(self, records, cursor):
        self.records,self.cursor=records,cursor
        self.reads=0
    def read(self,cursor):
        self.reads+=1
        return Page(tuple(self.records),self.cursor)
    def classify(self,record,previous):
        if record.data.get("review"):
            return {"state":"review","reason":"unvalidated_state"}
        return {"state":"ready","sale":record.data}

def receipt(source="syndata", sale_id="123", total="10.00", terminal="1"):
    return dict(source=source,branchCode="1",terminalId=terminal,saleId=sale_id,
        openedAt="2026-12-07T09:00:00-03:00",receivedAt="2026-12-07T09:01:00-03:00",
        reversedAt=None,hasPaymentRecord=True,isReversed=False,hasItemCancellation=False,
        registeredUnits="1",cancelledUnits="0",totalAmount=total)

def record(**kw):
    value=receipt(**kw)
    return Record("1",value["saleId"],value)

class RuntimeTests(unittest.TestCase):
    def test_registry(self):
        self.assertEqual(builtins().resolve("syndata","pilot-1").engine,"firebird")
        with self.assertRaises(ValueError):
            builtins().resolve("mysql","pilot-1")
        p=Provider("test_erp","mysql","r1",lambda:None)
        self.assertEqual(Registry([p]).resolve("test_erp","r1"),p)
    def test_authorization_and_durable_revisions(self):
        with tempfile.TemporaryDirectory() as d:
            path=str(Path(d)/"pdv.db")
            s=ModuleStore(path,"syndata","1")
            r=Reader([record()],"one")
            self.assertFalse(sync_once(s,r,{"1"},authorized=False))
            self.assertEqual(r.reads,0)
            sync_once(s,r,{"1"},authorized=True)
            first=s.pending()
            s.close()
            s=ModuleStore(path,"syndata","1")
            self.assertEqual(s.pending(),first)
            self.assertTrue(s.acknowledge(*first[:3]))
            for i,total in enumerate(("10.00","11.00","10.00"),2):
                sync_once(s,Reader([record(total=total)],str(i)),{"1"},authorized=True)
            second=s.pending()
            self.assertEqual(second[2],2)
            self.assertTrue(s.acknowledge(*second[:3]))
            third=s.pending()
            self.assertEqual(third[2],3)
            self.assertTrue(s.acknowledge(*third[:3]))
            self.assertIsNone(s.pending())
            s.close()
            with self.assertRaises(ValueError):
                ModuleStore(path,"other_erp","1")
    def test_review_and_scope(self):
        s=ModuleStore(":memory:","test_erp","1")
        sync_once(s,Reader([Record("1","123",{"review":True})],"one"),{"1"},authorized=True)
        self.assertEqual(s.reviews(),[("123","unvalidated_state")])
        with self.assertRaises(ValueError):
            sync_once(s,Reader([record()],"two"),{"1"},authorized=True)
        self.assertEqual(s.cursor(),"one")
        sync_once(s,Reader([record(source="test_erp")],"two"),{"1"},authorized=True)
        self.assertEqual(s.reviews(),[])
        self.assertEqual(s.pending()[3]["source"],"test_erp")
        s.close()

class EnrollmentTests(unittest.TestCase):
    def test_agent_scope_and_separate_credential(self):
        _,e,_=fixture()
        scope=e["scope"]
        site={k:scope[k] for k in ("organizationId","siteId")}
        class Transport:
            def enroll_pdv(self):
                return {"scope":scope,"credential":"x"*48}
        v=Vault()
        result=attach_to_agent(Transport(),v,site)
        self.assertEqual(result["state"],"waiting_configuration")
        self.assertNotIn("credential",result)
        wrong={**site,"siteId":"66666666-6666-4666-8666-666666666666"}
        with self.assertRaises(ValueError):
            attach_to_agent(Transport(),Vault(),wrong)

if __name__=="__main__":
    unittest.main()
