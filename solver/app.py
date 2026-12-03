"""FastAPI service: POST /solve (PRD §5). Stateless; the caller's checker validates every plan (D-03)."""

import hmac
import os

from fastapi import Depends, FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse, Response

from contract import SolveRequest
from solve import PinConflict, TimeLimitExceeded, plan_json, solve

app = FastAPI(title="truckroll-solver", version="0.1.0")


@app.get("/health")
def health() -> dict:
    return {"ok": True}


def require_token(request: Request) -> None:
    """D-81: who may call POST /solve. SOLVER_TOKEN unset off Vercel (laptop, CI) = open, as before. SOLVER_TOKEN set =
    `Authorization: Bearer <token>` required (constant-time compare), else 401. On Vercel (VERCEL set) with no token:
    503, fails closed, so a deployed solver is never an open compute endpoint. A FastAPI dependency, so it answers
    before the body is parsed or validated. Read per request; never echoes the token."""
    token = os.environ.get("SOLVER_TOKEN", "")
    if not token:
        if os.environ.get("VERCEL"):
            raise HTTPException(status_code=503, detail="not-configured")
        return
    given = request.headers.get("authorization") or ""
    if not hmac.compare_digest(given.encode(), f"Bearer {token}".encode()):
        raise HTTPException(status_code=401, detail="unauthorized")


@app.post("/solve", dependencies=[Depends(require_token)])
def solve_endpoint(req: SolveRequest) -> Response:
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
