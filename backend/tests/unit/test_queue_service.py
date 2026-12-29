"""a task that couldn't be queued keeps Google's error as its cause, which decides what the user sees."""

import types
from concurrent.futures import ThreadPoolExecutor

import grpc
import pytest
from google.cloud import tasks_v2
from google.cloud.tasks_v2.services.cloud_tasks.transports import CloudTasksGrpcTransport

from core.errors import QUEUE_FAILED_MESSAGE, describe_error, is_transient, to_http_error
from services.queue_service import CloudTasksService, QueueError

TRY_AGAIN = (503, "Finalize failed: A dependency is unavailable. Try again shortly.")


def queue_service(client):
    service = object.__new__(CloudTasksService)
    service._client = client
    service._queue_path = "projects/p/locations/l/queues/q"
    return service


@pytest.fixture
def connect():
    """builds a service that uses Google's real client against a local port"""
    channels = []

    def apply(port):
        channels.append(grpc.insecure_channel(f"127.0.0.1:{port}"))
        return queue_service(tasks_v2.CloudTasksClient(transport=CloudTasksGrpcTransport(channel=channels[-1])))

    yield apply
    for channel in channels:
        channel.close()


@pytest.fixture
def refusing(connect):
    """a local Cloud Tasks that answers every task with the given grpc status"""
    servers = []

    def apply(status):
        create_task = grpc.unary_unary_rpc_method_handler(lambda _, context: context.abort(status, "quoted by google"))
        service = grpc.method_handlers_generic_handler("google.cloud.tasks.v2.CloudTasks", {"CreateTask": create_task})
        servers.append(grpc.server(ThreadPoolExecutor(1)))
        servers[-1].add_generic_rpc_handlers((service,))
        port = servers[-1].add_insecure_port("127.0.0.1:0")
        servers[-1].start()
        return connect(port)

    yield apply
    for server in servers:
        server.stop(None)


def failed_publish(service):
    with pytest.raises(QueueError, match="^cloud tasks publish failed: ") as caught:
        service.publish_task("https://worker.invalid", {"action": "ingest"})
    return caught.value


def shown(error):
    response = to_http_error(error, "finalize")
    return response.status_code, response.detail


@pytest.mark.parametrize("status", ["UNAVAILABLE", "DEADLINE_EXCEEDED", "RESOURCE_EXHAUSTED", "INTERNAL"])
def test_a_queue_that_is_down_asks_the_user_to_try_again(refusing, status):
    error = failed_publish(refusing(grpc.StatusCode[status]))
    assert shown(error) == TRY_AGAIN
    assert (is_transient(error), describe_error(error)) == (True, QUEUE_FAILED_MESSAGE)


def test_a_queue_that_cannot_be_reached_asks_the_user_to_try_again(connect):
    # nothing listens on port 1
    error = failed_publish(connect(1))
    assert shown(error) == TRY_AGAIN
    assert is_transient(error)


@pytest.mark.parametrize(
    "status", ["PERMISSION_DENIED", "UNAUTHENTICATED", "NOT_FOUND", "INVALID_ARGUMENT", "UNIMPLEMENTED"]
)
def test_a_refusal_that_will_not_fix_itself_is_a_500(refusing, status):
    error = failed_publish(refusing(grpc.StatusCode[status]))
    assert shown(error) == (500, "Finalize failed")
    assert not is_transient(error)


def test_a_bug_is_not_reported_as_a_refused_task():
    def create_task(request):
        raise KeyError("bug")

    with pytest.raises(KeyError):
        queue_service(types.SimpleNamespace(create_task=create_task)).publish_task("https://worker.invalid", {})
