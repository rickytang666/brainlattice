from pydantic import BaseModel, Field


class GraphNode(BaseModel):
    id: str = Field(..., description="unique identifier for the concept (singular, sentence case)")
    content: str | None = Field(None, description="concise study notes in obsidian markdown, formulas in latex")
    aliases: list[str] = Field(default_factory=list, description="list of alternative names or synonyms found in text")
    outbound_links: list[str] = Field(default_factory=list, description="list of concepts this node points to")
    inbound_links: list[str] = Field(default_factory=list, description="list of concepts pointing to this node")


class GraphData(BaseModel):
    nodes: list[GraphNode] = []
