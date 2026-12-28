import boto3
import uuid
from typing import Optional
from botocore.config import Config
from botocore.exceptions import ClientError
from core.config import get_settings
import io

settings = get_settings()

def export_key(project_id) -> str:
    # a caller can write the same id in another case; every spelling must name one file
    return f"exports/{uuid.UUID(str(project_id))}.zip"

class S3StorageService:
    """s3-compatible storage service for cloudflare r2"""
    
    def __init__(self):
        self.s3_client = boto3.client(
            's3',
            endpoint_url=settings.R2_S3_API_URL,
            aws_access_key_id=settings.R2_ACCESS_KEY_ID,
            aws_secret_access_key=settings.R2_SECRET_ACCESS_KEY,
            config=Config(signature_version='s3v4'),
            region_name='auto'  # r2 uses 'auto' or specific region
        )
        self.bucket = settings.R2_BUCKET

    def upload_file(self, content: bytes, filename: str) -> str:
        """upload bytes to r2 and return the key"""
        try:
            self.s3_client.upload_fileobj(
                io.BytesIO(content),
                self.bucket,
                filename
            )
            return filename
        except Exception as e:
            raise Exception(f"failed to upload to r2: {str(e)}")

    def download_file(self, filename: str) -> bytes:
        """download bytes from r2"""
        try:
            buffer = io.BytesIO()
            self.s3_client.download_fileobj(self.bucket, filename, buffer)
            return buffer.getvalue()
        except Exception as e:
            raise Exception(f"failed to download from r2: {str(e)}")

    def file_size(self, filename: str) -> Optional[int]:
        """size in bytes, or None when r2 has no such file"""
        try:
            return self.s3_client.head_object(Bucket=self.bucket, Key=filename)["ContentLength"]
        except ClientError as e:
            if e.response["Error"]["Code"] in ("404", "NoSuchKey", "NotFound"):
                return None
            raise

    def delete_file(self, filename: str):
        """delete file from r2"""
        try:
            self.s3_client.delete_object(Bucket=self.bucket, Key=filename)
        except Exception as e:
            raise Exception(f"failed to delete from r2: {str(e)}")

    def get_download_url(self, filename: str, expires_in: int = 3600) -> str:
        """generate a signed url for downloading from r2"""
        try:
            url = self.s3_client.generate_presigned_url(
                'get_object',
                Params={'Bucket': self.bucket, 'Key': filename},
                ExpiresIn=expires_in
            )
            return url
        except Exception as e:
            raise Exception(f"failed to generate signed url: {str(e)}")

    def get_upload_url(self, filename: str, content_type: str = 'application/pdf', expires_in: int = 3600) -> str:
        """generate a signed url for uploading (PUT) to r2"""
        try:
            url = self.s3_client.generate_presigned_url(
                'put_object',
                Params={
                    'Bucket': self.bucket, 
                    'Key': filename,
                    'ContentType': content_type
                },
                ExpiresIn=expires_in
            )
            return url
        except Exception as e:
            raise Exception(f"failed to generate upload url: {str(e)}")

def get_storage_service():
    return S3StorageService()
