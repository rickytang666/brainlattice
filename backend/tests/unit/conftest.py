import pytest
from export_harness import renewing_threads


@pytest.fixture(autouse=True)
def renewals_end_with_the_test(monkeypatch):
    # asks for monkeypatch so this ends first, while the fakes a renewal uses are still in place
    yield
    for thread in renewing_threads():
        thread.join(timeout=2)
    leaked = renewing_threads()
    for thread, stopped in leaked.items():
        stopped.set()
        thread.join(timeout=2)
    if leaked:
        pytest.fail("the test left an export hold renewal running", pytrace=False)
