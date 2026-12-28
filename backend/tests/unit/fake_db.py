class FakeQuery:
    """A query over a fixed list of rows; filters are ignored, so each fake database picks the rows"""

    def __init__(self, rows):
        self.rows = rows

    def filter(self, *args):
        return self

    def with_for_update(self):
        return self

    def limit(self, n):
        return FakeQuery(self.rows[:n])

    def first(self):
        return self.rows[0] if self.rows else None

    def all(self):
        return list(self.rows)

    def count(self):
        return len(self.rows)
