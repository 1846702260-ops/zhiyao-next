import unittest
from live_budget import TestBudget as Budget


class AllocationTests(unittest.TestCase):
    def test_parallel(self):
        b = Budget(calls=4, input_limit=60000, output_limit=32000)
        worker, cap = b.reserve("analysis", 3000)
        chat, short = b.reserve("chat", 8000)
        self.assertEqual((cap, short), (12288, 4096))
        b.settle(chat, 2000, 200)
        b.settle(worker, 300, 5000)
        self.assertEqual(b.remaining, [2, 57700, 26800])
        self.assertEqual(b.reserve("review", 6000)[1], 12288)
        with self.assertRaises(KeyError):
            b.settle(worker, 300, 5000)

    def test_missing_usage(self):
        b = Budget(calls=3, input_limit=10000, output_limit=10000)
        self.assertEqual(b.reserve("chat", 1000)[1], 1808)
        with self.assertRaises(RuntimeError):
            b.reserve("chat", 1000)
        self.assertEqual(b.reserve("review", 2000)[1], 8192)
        with self.assertRaises(RuntimeError):
            b.reserve("analysis", 1000)


if __name__ == "__main__":
    unittest.main()
