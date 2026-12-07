import tempfile
import unittest
from pathlib import Path
from outbox import Outbox, normalize
from firebird_discovery import collect

def sale(**changes):
    return dict(branchCode="LOJA", terminalId="1", saleId="A",
                openedAt="2026-12-07T09:00:00-03:00", receivedAt="2026-12-07T09:01:00-03:00",
                hasPaymentRecord=True, isReversed=False, hasItemCancellation=False,
                registeredUnits="2", cancelledUnits="0", totalAmount="19.90",
                **changes)

class OutboxTests(unittest.TestCase):
    def test_restart_and_dedup(self):
        with tempfile.TemporaryDirectory() as directory:
            path = str(Path(directory)/"queue.db")
            q = Outbox(path)
            q.stage(None, "a", [sale(cpf="fake"), sale()])
            q.close()
            q = Outbox(path)
            self.assertEqual(q.cursor(), "a")
            rows = q.pending()
            self.assertEqual(len(rows), 1)
            seq, rev, payload = rows[0]
            self.assertNotIn("cpf", payload)
            self.assertFalse(q.acknowledge(seq, "wrong"))
            self.assertTrue(q.acknowledge(seq, rev))
            self.assertEqual(q.pending(), [])
            q.close()
    def test_rollback(self):
        q = Outbox(":memory:", capacity=1)
        with self.assertRaises(RuntimeError):
            q.stage(None, "a", [sale(), {**sale(), "terminalId":"2"}])
        self.assertIsNone(q.cursor())
        self.assertEqual(q.pending(), [])
        q.stage(None, "b", [sale()])
        with self.assertRaises(ValueError):
            q.stage(None, "c", [])
        q.close()
    def test_cancel_revision_and_order(self):
        q = Outbox(":memory:")
        q.stage(None, "a", [sale()])
        q.stage("a", "b", [{**sale(), "isReversed":True}])
        first, second = q.pending()
        self.assertNotEqual(first[1], second[1])
        self.assertFalse(q.acknowledge(second[0], second[1]))
        self.assertTrue(q.acknowledge(first[0], first[1]))
        self.assertTrue(q.acknowledge(second[0], second[1]))
        q.close()
    def test_validation(self):
        for bad in [{"hasPaymentRecord":"false"}, {"receivedAt":None},
                    {"registeredUnits":"NaN"}, {"totalAmount":"1.001"},
                    {"openedAt":"2026-12-07T09:00:00"}]:
            with self.assertRaises(ValueError):
                normalize({**sale(), **bad})

class DiscoveryTests(unittest.TestCase):
    def test_metadata_only(self):
        class Cursor:
            def execute(self, sql):
                assert sql.lstrip().startswith("SELECT")
                assert "RDB$" in sql
                self.sql = sql
            def fetchone(self):
                return ("2.5.9",)
            def fetchall(self):
                if "RDB$FIELDS d" in self.sql:
                    return [("VENDA","ID",0,8,0,0,4)]
                return [("VENDA","PRIMARY KEY","PK","ID",0)]
        report = collect(Cursor())
        self.assertEqual(report["engine_version"], "2.5.9")
        self.assertEqual(report["fields"][0]["field"], "ID")
        self.assertEqual(report["keys"][0]["kind"], "PRIMARY KEY")

if __name__ == "__main__":
    unittest.main()
