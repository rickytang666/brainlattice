"""a key its provider rejects stops an ingest before a project or job exists; a check that can't finish does not."""
import asyncio
import io

import httpx
import pytest
from fastapi import HTTPException, UploadFile

from core.dependencies import UserContext
from core.errors import UserFacingError
from core.llm_key import PROVIDERS, LLMKey
from routers import ingest
from schemas.ingest import FinalizeUploadRequest, RequestUploadRequest
from services import task_orchestrator
from services.llm import key_check
from services.llm.key_check import check_llm_key

KEY = "secret-key"
# what each provider answered to a made-up key on 2026-12-22
BAD_KEY_STATUS = {"anthropic": 401, "openai": 401, "gemini": 400, "openrouter": 401}


@pytest.fixture
def provider_api(monkeypatch):
    """answers every key check with one status or error, recording the requests"""
    requests = []
    real_client = httpx.AsyncClient

    def answer(result, body=None):
        def handle(request):
            requests.append(request)
            if isinstance(result, Exception):
                raise result
            return httpx.Response(result, json=body or {})

        monkeypatch.setattr(
            key_check.httpx, "AsyncClient", lambda **kw: real_client(transport=httpx.MockTransport(handle), **kw)
        )
        return requests

    return answer


class TestCheck:
    @pytest.mark.parametrize("provider", PROVIDERS)
    def test_accepted_key_is_returned_after_one_get(self, provider_api, provider):
        requests = provider_api(200)
        llm = LLMKey(provider, KEY)
        assert asyncio.run(check_llm_key(llm)) == llm
        assert [r.method for r in requests] == ["GET"]
        assert KEY not in str(requests[0].url)
        assert any(KEY in value for value in requests[0].headers.values())

    @pytest.mark.parametrize("provider", PROVIDERS)
    def test_rejected_key_names_the_provider_not_the_key(self, provider_api, provider):
        provider_api(BAD_KEY_STATUS[provider])
        with pytest.raises(UserFacingError, match=f"{provider} rejected this api key") as exc:
            asyncio.run(check_llm_key(LLMKey(provider, KEY)))
        assert KEY not in str(exc.value)

    @pytest.mark.parametrize("result", [429, 503, httpx.ConnectTimeout("slow"), httpx.ConnectError("down")])
    def test_inconclusive_check_lets_the_key_through(self, provider_api, result):
        provider_api(result)
        llm = LLMKey("openai", KEY)
        assert asyncio.run(check_llm_key(llm)) == llm

    @pytest.mark.parametrize("provider", ["openai", "anthropic"])
    def test_restricted_key_that_cannot_list_models_is_not_rejected(self, provider_api, provider):
        provider_api(403)
        assert asyncio.run(check_llm_key(LLMKey(provider, KEY)))

    def test_openai_401_for_a_missing_permission_is_not_a_rejected_key(self, provider_api):
        message = "You have insufficient permissions for this operation. Missing scopes: api.model.read."
        provider_api(401, {"error": {"message": message}})
        assert asyncio.run(check_llm_key(LLMKey("openai", KEY)))

    def test_key_that_cannot_be_a_header_is_rejected_without_a_request(self, provider_api):
        requests = provider_api(200)
        with pytest.raises(UserFacingError, match="rejected"):
            asyncio.run(check_llm_key(LLMKey("openai", "sk-…")))
        assert requests == []

    def test_missing_key(self):
        with pytest.raises(UserFacingError, match="api key is required"):
            asyncio.run(check_llm_key(None))


def request_upload(context):
    return ingest.request_upload(RequestUploadRequest(filename="a.pdf"), context=context)


def finalize_upload(context):
    request = FinalizeUploadRequest(project_id="p", s3_key="k", filename="a.pdf")
    return ingest.finalize_upload(background_tasks=None, request=request, context=context)


def upload(context):
    file = UploadFile(io.BytesIO(b"%PDF"), filename="a.pdf")
    return ingest.upload_file(background_tasks=None, file=file, context=context)


def retry(context):
    return ingest.retry_ingest("job_1", background_tasks=None, context=context)


@pytest.mark.parametrize("route", [request_upload, finalize_upload, upload, retry])
@pytest.mark.parametrize(
    "llm,message", [(LLMKey("anthropic", KEY), "anthropic rejected this api key"), (None, "api key is required")]
)
def test_every_ingest_route_stops_before_creating_anything(provider_api, monkeypatch, route, llm, message):
    provider_api(401)
    monkeypatch.setattr(ingest, "_get_owned_job", lambda *_: {})

    class Orchestrator:
        def __getattr__(self, name):
            raise AssertionError(f"{name} must not run without a working key")

    monkeypatch.setattr(task_orchestrator, "TaskOrchestrator", Orchestrator)

    with pytest.raises(HTTPException) as exc:
        asyncio.run(route(UserContext(user_id="u", llm=llm)))
    assert exc.value.status_code == 400
    assert message in exc.value.detail
    assert KEY not in exc.value.detail
