"""a refused task keeps Google's error as its cause, which decides what the user sees."""

import types

import pytest
from google.api_core.exceptions import PermissionDenied, ServiceUnavailable

from core.errors import describe_error, is_transient, to_http_error
from services.queue_service import CloudTasksService, QueueError


def refused_with(error):
    def create_task(request):
        raise error

    service = object.__new__(CloudTasksService)
    service._client = types.SimpleNamespace(create_task=create_task)
    service._queue_path = "projects/p/locations/l/queues/q"
    with pytest.raises(QueueError, match="^cloud tasks publish failed: ") as caught:
        service.publish_task("https://worker.invalid", {"action": "ingest"})
    return caught.value


@pytest.mark.parametrize("cls", [PermissionDenied, ServiceUnavailable])
def test_a_refused_task_is_a_500_that_names_the_cause(cls):
    cause = cls("quoted by google")
    error = refused_with(cause)
    assert error.__cause__ is cause
    shown = to_http_error(error, "finalize")
    assert (shown.status_code, shown.detail) == (500, "Finalize failed")
    assert (is_transient(error), describe_error(error)) == (False, cls.__name__)
