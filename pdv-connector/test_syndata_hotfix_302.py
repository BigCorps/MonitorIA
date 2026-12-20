"""Regression coverage for the locally homologated Syndata 3.02 hotfix."""
import unittest
from unittest.mock import patch
from datetime import date
from contextlib import nullcontext
import syndata_queries as q
import syndata_reader as sr
from provider import Page, Record
from module_runtime import ModuleStore
from test_syndata import fixture as sale_fixture


def invalid_utf8():
    return UnicodeDecodeError("utf-8", b"\xdaN", 0, 1, "invalid continuation byte")


class EncodingTests(unittest.TestCase):
    def test_decoder(self):
        self.assertEqual(q._decode_item_description(bytes.fromhex("436166e9")), "Caf\u00e9")
        self.assertEqual(q._decode_item_description(bytes.fromhex("436166c3a9")), "Caf\u00e9")
        self.assertEqual(q._decode_item_description(bytes.fromhex("da4e")), "\u00daN")
        self.assertIsNone(q._decode_item_description(None))
        self.assertEqual(q._decode_item_description("ABC"), "ABC")

    def test_item_and_payment_fallback(self):
        def fetch(cur, query, params, maximum=10000):
            self.assertEqual(params, (16672,))
            if "CHARACTER SET OCTETS" not in query:
                raise invalid_utf8()
            if "PAYMENT_DESCRIPTION" in query:
                return [{"PAYMENT_DESCRIPTION": bytes.fromhex("4372e96469746f")}]
            return [{"DESCRICAO": bytes.fromhex("da4e"), "QUANTIDADE": 3}]
        with patch.object(q, "rows", side_effect=fetch):
            self.assertEqual(q._item_rows(None, 16672), [{"DESCRICAO": "\u00daN", "QUANTIDADE": 3}])
            self.assertEqual(q._payment_rows(None, 16672), [{"PAYMENT_DESCRIPTION": "Cr\u00e9dito"}])

    def test_valid_text_does_not_retry(self):
        expected = [{"DESCRICAO": "Caf\u00e9"}]
        with patch.object(q, "rows", return_value=expected) as fetch:
            self.assertEqual(q._item_rows(None, 1), expected)
            fetch.assert_called_once_with(None, q.ITEMS, (1,))


class DeferredTests(unittest.TestCase):
    def setUp(self):
        self.reader = sr.SyndataReader(lambda: nullcontext(None), 1,
            date(2026, 12, 14), date(2026, 12, 14), {"1"})
        self.store = ModuleStore(":memory:", "syndata", "1")
        self.addCleanup(self.store.close)

    def test_scoped_turns_propagate_through_read_and_retry(self):
        order,items,payments,movements,_,_=sale_fixture()
        movements[0]["SESSAO"]=3
        reader=sr.SyndataReader(lambda:nullcontext(None),1,date(2026,12,1),date(2026,12,1),
            {"2"},session_terminal_map={"3":"2","4":"2"})
        current={"1":{"1","3","5"},"4":{"2"}}
        with patch.object(sr,"terminal_inventory",return_value=current), \
             patch.object(sr,"page",return_value=[order]), \
             patch.object(sr,"details",return_value=(items,payments,movements)), \
             patch.object(sr,"order_by_id",return_value=order):
            page=reader.read(None)
            receipt=reader.classify(page.records[0],None)
            self.assertEqual(receipt["sale"]["terminalId"],"2")
            self.assertEqual(reader.classify(reader._retry_record("10"),None),receipt)
        with patch.object(sr,"terminal_inventory",return_value={"3":{"1"},"4":{"2"}}), \
             patch.object(sr,"page") as query:
            with self.assertRaisesRegex(ValueError,"session_terminal_conflict"):
                reader.read(None)
            query.assert_not_called()

    def test_page_and_retry(self):
        def details(cur, store, order_id):
            if order_id == 16672:
                raise invalid_utf8()
            return [], [], []
        with patch.object(sr, "terminal_inventory", return_value={}), \
             patch.object(sr, "page", return_value=[
                {"LOJA": 1, "CODIGO": 16672},
                {"LOJA": 1, "CODIGO": 16673}]), \
             patch.object(sr, "details", side_effect=details):
            page = self.reader.read(None)
        self.assertEqual(len(page.records), 2)
        self.assertTrue(page.records[0].data["encoding_read_error"])
        self.assertEqual(page.records[1].sale_id, "16673")
        def valid(order, *args):
            sale_id = str(order["CODIGO"])
            return {"state": "ready", "sale": dict(
                source="syndata", branchCode="1", terminalId="1", saleId=sale_id,
                openedAt="2026-12-14T09:00:00-03:00",
                receivedAt="2026-12-14T09:01:00-03:00", reversedAt=None,
                hasPaymentRecord=True, isReversed=False, hasItemCancellation=False,
                registeredUnits="1", cancelledUnits="0", totalAmount="10.00")}
        with patch.object(sr, "map_order", side_effect=valid):
            self.store.apply_page(None, page, self.reader, {"1"})
            self.assertEqual(self.store.reviews(), [("16672", "encoding_read_error")])
            self.assertEqual(self.store.pending()[1], "16673")
            self.store.acknowledge(*self.store.pending()[:3])
            recovered = Record("1", "16672", dict(
                order={"LOJA": 1, "CODIGO": 16672}, items=[], payments=[],
                movements=[], inventory={}))
            with patch.object(self.reader, "_retry_record", return_value=recovered) as retry:
                self.assertFalse(self.reader.retry_encoding(self.store, {"1"}, lambda: False))
                retry.assert_not_called()
                self.assertTrue(self.reader.retry_encoding(self.store, {"1"}, lambda: True))
            self.assertEqual(self.store.reviews(), [])
            self.assertEqual(self.store.pending()[1], "16672")
            self.assertEqual(self.store.cursor(), page.next_cursor)

    def test_unreadable_record_stays_in_review(self):
        record = Record("1", "16672", dict(order={}, encoding_read_error=True))
        self.store.apply_page(None, Page((record,), "cursor"), self.reader, {"1"})
        with patch.object(self.reader, "_retry_record", return_value=None):
            self.assertTrue(self.reader.retry_encoding(self.store, {"1"}, lambda: True))
        self.assertEqual(self.store.reviews(), [("16672", "encoding_read_error")])
        self.assertEqual(self.store.cursor(), "cursor")
        self.assertIsNone(self.store.pending())


if __name__ == "__main__":
    unittest.main()
