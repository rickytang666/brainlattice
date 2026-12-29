import sys

import pytest


@pytest.fixture(autouse=True)
def renewals_end_with_the_test(monkeypatch):
    # asks for monkeypatch so this ends first, while the fakes a renewal uses are still in place
    yield
    # the harness loads the whole app, which takes seconds, and without this module no renewal can be running
    if "services.export_hold" not in sys.modules:
        return
    from export_harness import renewing_threads

    for thread in renewing_threads():
        thread.join(timeout=2)
    leaked = renewing_threads()
    for thread, stopped in leaked.items():
        stopped.set()
        thread.join(timeout=2)
    if leaked:
        pytest.fail("the test left an export hold renewal running", pytrace=False)
