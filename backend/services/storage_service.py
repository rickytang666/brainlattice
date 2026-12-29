import io
import uuid

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError
from s3transfer.exceptions import RetriesExceededError, S3DownloadFailedError

from core.config import get_settings

settings = get_settings()

# s3transfer's errors don't inherit from botocore's
_R2_ERRORS = (BotoCoreError, ClientError, RetriesExceededError, S3DownloadFailedError)


class StorageError(Exception):
    """r2 refused a request or couldn't be reached"""


def export_key(project_id) -> str:
    # a caller can write the same id in another case; every spelling must name one file
    return f"exports/{uuid.UUID(str(project_id))}.zip"


class S3StorageService:
    def __init__(self):
        self.s3_client = boto3.client(
            "s3",
            endpoint_url=settings.R2_S3_API_URL,
            aws_access_key_id=settings.R2_ACCESS_KEY_ID,
            aws_secret_access_key=settings.R2_SECRET_ACCESS_KEY,
            config=Config(signature_version="s3v4"),
            region_name="auto",  # r2 uses 'auto' or specific region
        )
        self.bucket = settings.R2_BUCKET

    def upload_file(self, content: bytes, filename: str) -> str:
        try:
            self.s3_client.upload_fileobj(io.BytesIO(content), self.bucket, filename)
            return filename
        except _R2_ERRORS as e:
            raise StorageError(f"failed to upload to r2: {e!s}") from e

    def download_file(self, filename: str) -> bytes:
        try:
            buffer = io.BytesIO()
            self.s3_client.download_fileobj(self.bucket, filename, buffer)
            return buffer.getvalue()
        except _R2_ERRORS as e:
            raise StorageError(f"failed to download from r2: {e!s}") from e

    def file_size(self, filename: str) -> int | None:
        """size in bytes, or None when r2 has no such file"""
        try:
            return self.s3_client.head_object(Bucket=self.bucket, Key=filename)["ContentLength"]
        except _R2_ERRORS as e:
            if isinstance(e, ClientError) and e.response["Error"]["Code"] in ("404", "NoSuchKey", "NotFound"):
                return None
            raise StorageError(f"failed to read a file's size from r2: {e!s}") from e

    def delete_file(self, filename: str):
        try:
            self.s3_client.delete_object(Bucket=self.bucket, Key=filename)
        except _R2_ERRORS as e:
            raise StorageError(f"failed to delete from r2: {e!s}") from e

    def get_download_url(self, filename: str, expires_in: int = 3600) -> str:
        try:
            url = self.s3_client.generate_presigned_url(
                "get_object", Params={"Bucket": self.bucket, "Key": filename}, ExpiresIn=expires_in
            )
            return url
        except _R2_ERRORS as e:
            raise StorageError(f"failed to generate signed url: {e!s}") from e

    def get_upload_url(self, filename: str, content_type: str = "application/pdf", expires_in: int = 3600) -> str:
        try:
            url = self.s3_client.generate_presigned_url(
                "put_object",
                Params={"Bucket": self.bucket, "Key": filename, "ContentType": content_type},
                ExpiresIn=expires_in,
            )
            return url
        except _R2_ERRORS as e:
            raise StorageError(f"failed to generate upload url: {e!s}") from e


def get_storage_service():
    return S3StorageService()
