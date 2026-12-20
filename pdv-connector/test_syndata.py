import unittest
from datetime import date, time
from decimal import Decimal
from syndata_adapter import map_order
from syndata_queries import page, ORDERS, REVERSED, scoped_terminal_inventory

def fixture():
    o = dict(CODIGO=10, LOJA=1, SITUACAO="VDA HOMOLOG", CUPOM_CANCELADO=0,
        DATA=date(2026,12,1), HORA=time(9), DATA_VENDA=date(2026,12,1),
        HORA_VENDA=time(9,2), DATA_CANCEL=None, HORA_CANCEL=None,
        VALOR_FINAL=Decimal("19.99"), TROCO=Decimal("80.01"))
    i = [dict(QUANTIDADE=Decimal("2"), CANCELADO="N", DATA_CANC=None, HORA_CANC=None)]
    p = [dict(VALOR=Decimal("100"), IND_PGTO_REALIZADO="S", PAGTO_AUTORIZADO="N")]
    m = [dict(SESSAO=2, TIPO_LANCAMENTO="E", VALOR=Decimal("19.99"), EXCLUIDO=None)]
    return o,i,p,m,{"2":{"2"}},{"1","2"}

class AdapterTests(unittest.TestCase):
    def test_two_explicit_shifts_and_ambiguous_session_safety(self):
        approved={"3":"2","4":"2"}
        current={"1":{"1","3","5"},"4":{"2"}}
        self.assertIs(scoped_terminal_inventory(current,{"1","2"}),current)
        for observed in (current,{"1":{"1","3","5"},"3":{"2"}}):
            scoped=scoped_terminal_inventory(observed,{"2"},approved)
            for session in (3,4):
                o,i,p,m,_,_=fixture()
                m[0]["SESSAO"]=session
                receipt=map_order(o,i,p,m,scoped,{"2"})
                self.assertEqual(receipt["state"],"ready")
                self.assertEqual(receipt["sale"]["terminalId"],"2")
            o,i,p,m,_,_=fixture()
            m[0]["SESSAO"]=1
            self.assertEqual(map_order(o,i,p,m,scoped,{"2"})["state"],"review")
        for conflicted in ({"3":{"1"},"4":{"2"}}, {"4":{"2","3"}}, {"5":{"2"}}, {"1":{"1"}}, {"3":{"2"},"4":{"2"}}):
            with self.subTest(conflicted=conflicted),self.assertRaisesRegex(ValueError,"session_terminal_conflict"):
                scoped_terminal_inventory(conflicted,{"2"},approved)
    def test_cash_change(self):
        r=map_order(*fixture())
        self.assertEqual(r["state"],"ready")
        self.assertEqual(r["sale"]["totalAmount"],"19.99")
        self.assertEqual(r["sale"]["registeredUnits"],"2.000")
        self.assertEqual(r["sale"]["terminalId"],"2")
        self.assertTrue(r["sale"]["receivedAt"].endswith("-03:00"))
    def test_fiscal_details_and_reversal_preserve_same_sale(self):
        o,i,p,m,t,a=fixture()
        i[0].update(ITEM=1,CODIGO="001",DESCRICAO="Caneca",UNIDADE="UN",
            VL_UNITARIO=Decimal("9.995"),VALOR_FINAL_ITEM=Decimal("19.99"),
            VALOR_DESCONTO=Decimal("0"),DATA_LACTO=date(2026,12,1),HORA_LACTO=time(9,1))
        p[0].update(ORDEM=1,COD_FORMA_PG=1,PAYMENT_DESCRIPTION="DINHEIRO",
            TROCO_RATEADO=Decimal("80.01"),DESCONTO_RATEADO=Decimal("0"))
        old=map_order(o,i,p,m,t,a)["sale"]
        self.assertEqual(old["fiscalDetails"]["items"][0]["productCode"],"001")
        self.assertEqual(old["fiscalDetails"]["payments"][0]["method"],"cash")
        self.assertEqual(old["fiscalDetails"]["payments"][0]["change"],"80.01")
        self.assertTrue(old["fiscalDetails"]["items"][0]["recordedAt"].endswith("-03:00"))
        o.update(SITUACAO="HOMOLOG CANCEL",DATA_CANCEL=date(2026,12,2),HORA_CANCEL=time(10))
        reversed_sale=map_order(o,i,p,[],{},a,previous=old)["sale"]
        self.assertTrue(reversed_sale["isReversed"])
        self.assertEqual(reversed_sale["fiscalDetails"],old["fiscalDetails"])

    def test_details_incomplete_never_break_legacy_receipt(self):
        o,i,p,m,t,a=fixture()
        p[0].update(ORDEM=1,COD_FORMA_PG=1,PAYMENT_DESCRIPTION="DINHEIRO",
            TROCO_RATEADO=Decimal("0"),DESCONTO_RATEADO=Decimal("0"))
        r=map_order(o,i,p,m,t,a)
        self.assertEqual(r["state"],"ready")
        self.assertNotIn("fiscalDetails",r["sale"])

    def test_other_observed_paid_state(self):
        o,*rest=fixture()
        o["SITUACAO"]="VENDA SEPD"
        self.assertEqual(map_order(o,*rest)["state"],"ready")
    def test_quote(self):
        o,i,p,m,t,a=fixture()
        o["SITUACAO"]="PRECO"
        self.assertEqual(map_order(o,i,[],[],t,a)["state"],"ignored")
        self.assertEqual(map_order(o,i,p,m,t,a)["state"],"review")
    def test_full_cancellation_keeps_original_terminal(self):
        o,i,p,m,t,a=fixture()
        old=map_order(o,i,p,m,t,a)["sale"]
        o.update(SITUACAO="HOMOLOG CANCEL", DATA_CANCEL=date(2026,12,2), HORA_CANCEL=time(12))
        r=map_order(o,i,p,[],{},a,previous=old)
        self.assertEqual(r["state"],"ready")
        self.assertTrue(r["sale"]["isReversed"])
        self.assertEqual(r["sale"]["terminalId"],"2")
        self.assertEqual(r["sale"]["cancelledUnits"],"0.000")
        self.assertEqual(map_order(o,i,p,[],{},a)["state"],"review")
    def test_ambiguity(self):
        o,i,p,m,t,a=fixture()
        t["2"].add("1")
        self.assertEqual(map_order(o,i,p,m,t,a)["state"],"review")
    def test_uncancelled_items_with_midnight_default(self):
        o,i,p,m,t,a=fixture()
        i[0]["HORA_CANC"]=time(0)
        i.extend([dict(QUANTIDADE=Decimal("1"), CANCELADO="N", DATA_CANC=None, HORA_CANC=time(0)) for _ in range(2)])
        result=map_order(o,i,p,m,t,a)
        self.assertEqual(result["state"],"ready")
        self.assertEqual(result["sale"]["registeredUnits"],"4.000")
        self.assertEqual(result["sale"]["cancelledUnits"],"0.000")
        self.assertFalse(result["sale"]["hasItemCancellation"])
        self.assertEqual(result["sale"]["totalAmount"],"19.99")

    def test_real_or_ambiguous_cancellation_is_still_held(self):
        for changes in (
            dict(CANCELADO="S", DATA_CANC=None, HORA_CANC=time(0)),
            dict(CANCELADO="N", DATA_CANC=date(2026,12,1), HORA_CANC=time(0)),
            dict(CANCELADO="N", DATA_CANC=None, HORA_CANC=time(9,1)),
            dict(CANCELADO=None, DATA_CANC=None, HORA_CANC=time(0)),
        ):
            with self.subTest(changes=changes):
                o,i,p,m,t,a=fixture()
                i[0].update(changes)
                self.assertEqual(map_order(o,i,p,m,t,a)["reason"],"partial_cancellation_unvalidated")

    def test_partial_cancel(self):
        o,i,p,m,t,a=fixture()
        i[0]["CANCELADO"]="S"
        self.assertEqual(map_order(o,i,p,m,t,a)["reason"],"partial_cancellation_unvalidated")
    def test_mismatch_unknown_and_precision(self):
        o,i,p,m,t,a=fixture()
        p[0]["VALOR"]=Decimal("99")
        self.assertEqual(map_order(o,i,p,m,t,a)["reason"],"payment_mismatch")
        p[0]["VALOR"]=Decimal("100")
        i[0]["QUANTIDADE"]=Decimal("2.0001")
        self.assertEqual(map_order(o,i,p,m,t,a)["state"],"review")
        o["SITUACAO"]="UNKNOWN"
        self.assertEqual(map_order(o,i,p,m,t,a)["state"],"review")
    def test_cross_order_prior_rejected(self):
        o,i,p,m,t,a=fixture()
        old=map_order(o,i,p,m,t,a)["sale"]
        o["CODIGO"]=11
        self.assertEqual(map_order(o,i,p,m,t,a,previous=old)["reason"],"prior_identity_conflict")

class QueryTests(unittest.TestCase):
    def test_bounded_parameterized_pages(self):
        class Cursor:
            description=[("CODIGO",)]
            def execute(self,q,p):
                self.q,self.p=q,p
            def fetchmany(self,n):
                return [(10,)]
        c=Cursor()
        day=date(2026,12,1)
        self.assertEqual(page(c,1,day,day,day,0),[{"CODIGO":10}])
        self.assertEqual(c.q,ORDERS)
        self.assertEqual(c.p,(1,day,day,day,day,0))
        page(c,1,day,day,day,0,cancellations=True)
        self.assertEqual(c.q,REVERSED)
        with self.assertRaises(ValueError):
            page(c,1,day,date(2027,1,15),day,0)

if __name__ == "__main__":
    unittest.main()
