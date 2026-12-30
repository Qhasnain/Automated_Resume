import logging
import os

from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError

from app.api.ai import router as ai_router
from app.api.auth import router as auth_router
from app.api.dashboard import router as dashboard_router
from app.api.resume import router as resume_router
from app.db.database import SessionLocal
from app.models import *  # Import all models so Base.metadata knows about them

logger = logging.getLogger(__name__)

app = FastAPI(
    title="ResumeForge AI",
    description="Premium multi-tenant AI Resume Engineering SaaS platform",
    version="1.0.0",
)

DEFAULT_ALLOWED_ORIGINS = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "https://automated-resume-rho.vercel.app",
]

FRONTEND_URL = os.getenv("FRONTEND_URL", "")
configured_origins = [
    origin.strip().rstrip("/")
    for origin in FRONTEND_URL.split(",")
    if origin.strip() and origin.strip() != "*"
]
origins = list(dict.fromkeys([*DEFAULT_ALLOWED_ORIGINS, *configured_origins]))

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept"],
)


@app.exception_handler(SQLAlchemyError)
async def sqlalchemy_exception_handler(request: Request, exc: SQLAlchemyError):
    logger.error("Unhandled database error on %s %s: %s", request.method, request.url.path, type(exc).__name__)
    return JSONResponse(
        status_code=503,
        content={"detail": "Database service is temporarily unavailable. Please try again shortly."},
    )


app.include_router(auth_router)
app.include_router(resume_router)
app.include_router(ai_router)
app.include_router(dashboard_router)


@app.get("/")
def health_check():
    return {"status": "ok", "message": "ResumeForge AI API is running"}


@app.get("/api/health")
def api_health_check():
    db = SessionLocal()
    try:
        db.execute(text("SELECT 1"))
        return {"status": "ok", "database": "connected"}
    except SQLAlchemyError as exc:
        logger.error("Health check DB failure: %s", type(exc).__name__)
        return JSONResponse(
            status_code=503,
            content={"status": "degraded", "database": "unavailable"},
        )
    finally:
        db.close()
