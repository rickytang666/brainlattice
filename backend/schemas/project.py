from pydantic import BaseModel


class ProjectTransferRequest(BaseModel):
    source_id: str
    target_id: str


class ProjectTransferResponse(BaseModel):
    transferred_count: int
    success: bool
    error_message: str | None = None


class UpdateTitleRequest(BaseModel):
    title: str
