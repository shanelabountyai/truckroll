"""FastAPI service: POST /solve (PRD §5). Stateless; the caller's checker validates every plan (D-03)."""

import hmac
import os

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, Response

from contract import SolveRequest
from solve import PinConflict, TimeLimitExceeded, plan_json, solve

app = FastAPI(title="truckroll-solver", version="0.1.0")


@app.get("/health")
def health() -> dict:
    return {"ok": True}


def refused(authorization: str | None) -> Response | None:
    """D-81: who may call POST /solve. SOLVER_TOKEN unset off Vercel (laptop, CI) = open, as before. SOLVER_TOKEN set =
    `Authorization: Bearer <token>` required (constant-time compare). On Vercel (VERCEL set) with no token: 503, fails
    closed, so a deployed solver is never an open compute endpoint. Read per request; never echoes the token."""
    token = os.environ.get("SOLVER_TOKEN", "")
    if not token:
        if os.environ.get("VERCEL"):
            return JSONResponse(status_code=503, content={"error": "not-configured"})
        return None
    if hmac.compare_digest((authorization or "").encode(), f"Bearer {token}".encode()):
        return None
    return JSONResponse(status_code=401, content={"error": "unauthorized"})


@app.post("/solve")
def solve_endpoint(req: SolveRequest, request: Request) -> Response:
    if (r := refused(request.headers.get("authorization"))) is not None:
        return r
    # Canonical bytes (sorted keys, no spaces): the same request gives the same body (TR-04). A search the clock cut
    # short returns no plan at all (503), never a plan that depends on machine speed (D-18).
    try:
        plan = solve(req)
    except TimeLimitExceeded as e:
        return JSONResponse(status_code=503, content={"error": "time-limit", "detail": str(e)})
    except PinConflict as e:
        # D-37: a pin is never dropped or moved, so a day whose pins can't all be honoured has no plan; say which pins.
        return Response(content=plan_json(e.body()), status_code=422, media_type="application/json")
    return Response(content=plan_json(plan), media_type="application/json")
