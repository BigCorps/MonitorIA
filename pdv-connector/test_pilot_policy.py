import unittest
from datetime import date, datetime, time, timezone
from pilot_policy import eligible_order, scan_window


class PilotPolicyTests(unittest.TestCase):
    def setUp(self):
        self.start = datetime(2026, 12, 7, 15, 58, tzinfo=timezone.utc)

    def test_same_day_boundary(self):
        def order(clock):
            return {"DATA_VENDA": date(2026,12,7), "HORA_VENDA": clock}
        self.assertEqual(eligible_order(order(time(12,57,59)),None,self.start),"ignore")
        self.assertEqual(eligible_order(order(time(12,58)),None,self.start),"evaluate")

    def test_prior_receipt_and_missing_time(self):
        self.assertEqual(eligible_order({},None,self.start),"review")
        self.assertEqual(eligible_order({}, {"saleId":"1"},self.start),"evaluate")

    def test_scan_catchup(self):
        today=date(2026,12,12)
        self.assertEqual(scan_window(self.start,today),(date(2026,12,7),date(2026,12,8)))
        self.assertEqual(scan_window(self.start,today,date(2026,12,9)),(date(2026,12,8),date(2026,12,10)))
        self.assertEqual(scan_window(self.start,today,today),(date(2026,12,11),today))

    def test_naive_and_future_start(self):
        with self.assertRaises(ValueError): scan_window(datetime(2026,12,7),date(2026,12,7))
        with self.assertRaises(ValueError): scan_window(self.start,date(2026,12,6))


if __name__ == "__main__":
    unittest.main()
