import os
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from unittest.mock import MagicMock, patch

import pytest
from botocore.exceptions import (
    ClientError,
    EndpointConnectionError,
    IncompleteReadError,
    NoCredentialsError,
    ReadTimeoutError,
    ResponseStreamingError,
)
from s3transfer.exceptions import RetriesExceededError

sys.path.append(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))

from core.errors import describe_error, is_transient, to_http_error
from services import storage_service
from services.storage_service import S3StorageService, StorageError


@pytest.fixture
def mock_boto3():
    with patch("boto3.client") as mock:
        yield mock


def test_upload_file(mock_boto3):
    mock_s3 = MagicMock()
    mock_boto3.return_value = mock_s3

    service = S3StorageService()
    content = b"test content"
    filename = "test.pdf"

    result = service.upload_file(content, filename)

    assert result == filename
    mock_s3.upload_fileobj.assert_called_once()


def test_download_file(mock_boto3):
    mock_s3 = MagicMock()
    mock_boto3.return_value = mock_s3

    def side_effect(bucket, key, fileobj):
        fileobj.write(b"downloaded content")

    mock_s3.download_fileobj.side_effect = side_effect

    service = S3StorageService()

    content = service.download_file("test.pdf")

    assert content == b"downloaded content"
    mock_s3.download_fileobj.assert_called_once()


def test_delete_file(mock_boto3):
    mock_s3 = MagicMock()
    mock_boto3.return_value = mock_s3

    service = S3StorageService()

    service.delete_file("test.pdf")

    mock_s3.delete_object.assert_called_once_with(Bucket=service.bucket, Key="test.pdf")


def test_file_size(mock_boto3):
    head = mock_boto3.return_value.head_object
    head.return_value = {"ContentLength": 42}
    service = S3StorageService()

    assert service.file_size("test.pdf") == 42
    head.assert_called_once_with(Bucket=service.bucket, Key="test.pdf")


def test_file_size_of_a_missing_file(mock_boto3):
    mock_boto3.return_value.head_object.side_effect = ClientError({"Error": {"Code": "404"}}, "HeadObject")

    assert S3StorageService().file_size("test.pdf") is None


def test_file_size_does_not_hide_other_errors(mock_boto3):
    mock_boto3.return_value.head_object.side_effect = ClientError({"Error": {"Code": "403"}}, "HeadObject")

    with pytest.raises(StorageError):
        S3StorageService().file_size("test.pdf")


def refusal(status):
    return ClientError({"Error": {"Code": "Refused"}, "ResponseMetadata": {"HTTPStatusCode": status}}, "Operation")


# each method, and the boto3 call it makes
REMOTE_CALLS = {
    "upload": (lambda storage: storage.upload_file(b"pdf", "a.pdf"), "upload_fileobj"),
    "download": (lambda storage: storage.download_file("a.pdf"), "download_fileobj"),
    "size": (lambda storage: storage.file_size("a.pdf"), "head_object"),
    "delete": (lambda storage: storage.delete_file("a.pdf"), "delete_object"),
}
# signing a link never contacts r2, so it can only fail for want of credentials
SIGNING_CALLS = {
    "download link": (lambda storage: storage.get_download_url("a.pdf"), "generate_presigned_url"),
    "upload link": (lambda storage: storage.get_upload_url("a.pdf"), "generate_presigned_url"),
}
NO_CREDENTIALS = (NoCredentialsError(), False, "NoCredentialsError", 500)
# the error, whether the queue retries it, the reason we save, and the status a route gives it
FAILURES = [
    (refusal(403), False, "File storage returned HTTP 403", 500),
    (refusal(503), True, "File storage returned HTTP 503", 503),
    (EndpointConnectionError(endpoint_url="https://r2.invalid"), True, "Connection error", 503),
    NO_CREDENTIALS,
]
CASES = [
    *((name, *call, *failure) for name, call in REMOTE_CALLS.items() for failure in FAILURES),
    *((name, *call, *NO_CREDENTIALS) for name, call in SIGNING_CALLS.items()),
]


@pytest.mark.parametrize(
    "call,boto_method,cause,transient,reason,status",
    [case[1:] for case in CASES],
    ids=[f"{case[0]}: {case[5]}" for case in CASES],
)
def test_a_storage_failure_is_judged_by_its_cause(mock_boto3, call, boto_method, cause, transient, reason, status):
    getattr(mock_boto3.return_value, boto_method).side_effect = cause
    with pytest.raises(StorageError) as caught:
        call(S3StorageService())
    assert caught.value.__cause__ is cause
    assert (is_transient(caught.value), describe_error(caught.value)) == (transient, reason)
    assert to_http_error(caught.value, "upload").status_code == status


# what s3transfer retries, and so can end up in its RetriesExceededError
BROKEN_DOWNLOADS = [
    (IncompleteReadError(actual_bytes=3, expected_bytes=100), "Connection error"),
    (ResponseStreamingError(error="cut"), "Connection error"),
    (ConnectionResetError(), "Connection error"),
    (ReadTimeoutError(endpoint_url="https://r2.invalid"), "Timed out"),
    (TimeoutError(), "Timed out"),
]


@pytest.mark.parametrize("last,reason", BROKEN_DOWNLOADS, ids=[type(last).__name__ for last, _ in BROKEN_DOWNLOADS])
def test_a_download_that_gave_up_is_temporary(mock_boto3, last, reason):
    mock_boto3.return_value.download_fileobj.side_effect = RetriesExceededError(last)
    with pytest.raises(StorageError) as caught:
        S3StorageService().download_file("a.pdf")
    assert (is_transient(caught.value), describe_error(caught.value)) == (True, reason)
    assert to_http_error(caught.value, "download").status_code == 503


@pytest.fixture
def cut_off_storage(monkeypatch):
    """a local storage server that closes every download after 3 of its 100 bytes"""

    class Handler(BaseHTTPRequestHandler):
        def do_HEAD(self):
            self.send_response(200)
            self.send_header("Content-Length", "100")
            self.send_header("ETag", '"x"')
            self.end_headers()

        def do_GET(self):
            downloads.append(self.path)
            self.do_HEAD()
            self.wfile.write(b"cut")

        def log_message(self, *args):
            pass

    downloads = []
    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setattr(storage_service.settings, "R2_S3_API_URL", f"http://127.0.0.1:{server.server_port}")
    monkeypatch.setattr(storage_service.settings, "R2_BUCKET", "bucket")
    for name in ("R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY"):
        monkeypatch.setattr(storage_service.settings, name, "test")
    yield downloads
    server.shutdown()
    server.server_close()


def test_a_real_download_that_keeps_breaking_off_is_temporary(cut_off_storage):
    with pytest.raises(StorageError) as caught:
        S3StorageService().download_file("a.pdf")
    assert len(cut_off_storage) > 1
    assert isinstance(caught.value.__cause__, RetriesExceededError)
    assert (is_transient(caught.value), describe_error(caught.value)) == (True, "Connection error")


@pytest.mark.parametrize("call,boto_method", [*REMOTE_CALLS.values(), *SIGNING_CALLS.values()])
def test_a_bug_is_not_reported_as_a_storage_failure(mock_boto3, call, boto_method):
    getattr(mock_boto3.return_value, boto_method).side_effect = KeyError("bug")
    with pytest.raises(KeyError):
        call(S3StorageService())
