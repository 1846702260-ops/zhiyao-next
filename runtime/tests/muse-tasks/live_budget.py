"""Offline allocation for one explicitly authorized isolated run. No API access."""
from threading import Lock


class TestBudget:
    def __init__(self, *, calls, input_limit, output_limit):
        self.remaining = [calls, input_limit, output_limit]
        self.lock = Lock()
        self.pending = {}

    def reserve(self, stage, input_bound):
        """Reserve before sending. A lost usage response retains its entire hold."""
        if stage not in ("chat", "analysis", "review", "correction") or input_bound <= 0:
            raise ValueError("invalid request")
        with self.lock:
            calls, tokens, left = self.remaining
            cap = min(left, {"chat": min(4096, left - 8192), "analysis": 12288,
                             "review": 12288, "correction": 4800}[stage])
            if calls < 1 or tokens < input_bound or cap < 512:
                raise RuntimeError("test budget exhausted")
            self.remaining[:] = calls - 1, tokens - input_bound, left - cap
            self.pending[calls] = input_bound, cap
            return calls, cap

    def settle(self, ticket, prompt, completion):
        """Release unused tokens only with final provider usage."""
        with self.lock:
            if prompt <= 0 or completion < 0:
                raise ValueError("invalid usage")
            bound, cap = self.pending.pop(ticket)
            self.remaining[1] += bound - prompt
            self.remaining[2] += cap - completion
            if prompt > bound or completion > cap:
                self.remaining[0] = 0
                raise RuntimeError("usage exceeded reservation")
