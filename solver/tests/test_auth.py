"""D-81: the deployed solver's bearer token. Who may call POST /solve; the plan itself is unchanged (TR-04)."""

import json

import pytest
from fastapi.testclient import TestClient

from app import app
from conftest import FIXTURES, load


@pytest.fixture
def body() -> dict:
    fx = load(FIXTURES[0])
    return {"problem": fx["problem"], "timeLimitMs": fx.get("timeLimitMs", 10_000)}


@pytest.fixture(autouse=True)
def clean_env(monkeypatch):
    monkeypatch.delenv("SOLVER_TOKEN", raising=False)
    monkeypatch.delenv("VERCEL", raising=False)


def test_no_token_off_vercel_is_open_as_before(body):
    assert TestClient(app).post("/solve", json=body).status_code == 200


def test_no_token_on_vercel_fails_closed(monkeypatch, body):
    monkeypatch.setenv("VERCEL", "1")
    res = TestClient(app).post("/solve", json=body)
    assert res.status_code == 503 and res.json() == {"detail": "not-configured"}


@pytest.mark.parametrize("payload", [{}, {"problem": "junk"}])
def test_the_token_is_checked_before_the_body_is_validated(monkeypatch, payload):
    # Review finding: a check inside the handler ran only after FastAPI validated the body (422 for anyone).
    monkeypatch.setenv("VERCEL", "1")
    assert TestClient(app).post("/solve", json=payload).status_code == 503
    monkeypatch.setenv("SOLVER_TOKEN", "s3cret-token-value-0123")
    res = TestClient(app).post("/solve", json=payload)
    assert res.status_code == 401 and "timeLimitMs" not in res.text


@pytest.mark.parametrize("header", [None, "Bearer wrong-token-value", "s3cret-token-value-0123", "Basic s3cret-token-value-0123"])
def test_token_set_refuses_a_missing_or_wrong_bearer(monkeypatch, body, header):
    monkeypatch.setenv("SOLVER_TOKEN", "s3cret-token-value-0123")
    headers = {"authorization": header} if header else {}
    res = TestClient(app).post("/solve", json=body, headers=headers)
    assert res.status_code == 401 and "s3cret" not in res.text


def test_token_set_right_bearer_gives_the_same_bytes_as_open(monkeypatch, body):
    open_bytes = TestClient(app).post("/solve", json=body).content
    monkeypatch.setenv("SOLVER_TOKEN", "s3cret-token-value-0123")
    monkeypatch.setenv("VERCEL", "1")
    res = TestClient(app).post("/solve", json=body, headers={"authorization": "Bearer s3cret-token-value-0123"})
    assert res.status_code == 200 and res.content == open_bytes
    json.loads(res.content)


def test_health_needs_no_token(monkeypatch):
    monkeypatch.setenv("VERCEL", "1")
    assert TestClient(app).get("/health").json() == {"ok": True}
