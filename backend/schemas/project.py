from pydantic import BaseModel
from typing import Optional


class ProjectTransferRequest(BaseModel):
    source_id: str
    target_id: str


class ProjectTransferResponse(BaseModel):
    transferred_count: int
    success: bool
    error_message: Optional[str] = None


class UpdateTitleRequest(BaseModel):
    title: str
