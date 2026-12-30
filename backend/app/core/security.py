import hashlib
import hmac
import logging
import os
import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Optional, Tuple, Union

import bcrypt
import jwt
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.orm import Session

from app.db.database import DATABASE_URL, get_db

logger = logging.getLogger(__name__)

ALGORITHM = "HS256"
ACCESS_TOKEN_EXPIRE_MINUTES = 60 * 24 * 7  # 7 days
PASSWORD_RESET_EXPIRE_MINUTES = 15


def _load_secret_key() -> str:
    secret = os.getenv("SECRET_KEY", "").strip()
    if secret:
        if len(secret) < 32:
            logger.warning("SECRET_KEY is shorter than 32 characters; use a stronger random secret.")
        return secret

    is_production = (
        os.getenv("ENVIRONMENT", "").lower() == "production"
        or os.getenv("ENV", "").lower() == "production"
        or bool(os.getenv("RENDER"))
        or not DATABASE_URL.startswith("sqlite")
    )
    if is_production:
        raise RuntimeError(
            "SECRET_KEY environment variable is required in production and must not use a hardcoded fallback."
        )

    # Local SQLite development only: ephemeral random secret (never hardcoded in source control).
    logger.warning(
        "SECRET_KEY is not set; using an ephemeral random key for local development. "
        "Sessions will reset when the server restarts."
    )
    return secrets.token_urlsafe(32)


SECRET_KEY = _load_secret_key()

security = HTTPBearer(auto_error=True)


def _is_legacy_sha256_hash(hashed_password: str) -> bool:
    if len(hashed_password) != 64:
        return False
    try:
        int(hashed_password, 16)
        return True
    except ValueError:
        return False


def get_password_hash(password: str) -> str:
    password_bytes = password.encode("utf-8")
    if len(password_bytes) > 72:
        raise ValueError("Password must be 72 bytes or fewer.")
    salt = bcrypt.gensalt(rounds=12)
    return bcrypt.hashpw(password_bytes, salt).decode("utf-8")


def verify_password(plain_password: str, hashed_password: str) -> bool:
    if not plain_password or not hashed_password:
        return False

    # Modern bcrypt hash
    if hashed_password.startswith(("$2a$", "$2b$", "$2y$")):
        password_bytes = plain_password.encode("utf-8")
        if len(password_bytes) > 72:
            return False
        try:
            return bcrypt.checkpw(password_bytes, hashed_password.encode("utf-8"))
        except ValueError:
            return False

    # Legacy unsalted SHA-256 hash support for transparent migration of existing accounts
    if _is_legacy_sha256_hash(hashed_password):
        legacy_hash = hashlib.sha256(plain_password.encode("utf-8")).hexdigest()
        return hmac.compare_digest(legacy_hash, hashed_password.lower())

    return False


def needs_password_rehash(hashed_password: str) -> bool:
    return not hashed_password.startswith(("$2a$", "$2b$", "$2y$"))


def create_access_token(subject: Union[str, Any], expires_delta: Optional[timedelta] = None) -> str:
    now = datetime.now(timezone.utc)
    expire = now + (expires_delta or timedelta(minutes=ACCESS_TOKEN_EXPIRE_MINUTES))
    to_encode = {
        "exp": expire,
        "iat": now,
        "sub": str(subject),
        "type": "access",
    }
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def _password_fingerprint(hashed_password: str) -> str:
    return hashlib.sha256(hashed_password.encode("utf-8")).hexdigest()[:16]


def create_password_reset_token(user_id: str, hashed_password: str) -> str:
    now = datetime.now(timezone.utc)
    expire = now + timedelta(minutes=PASSWORD_RESET_EXPIRE_MINUTES)
    to_encode = {
        "exp": expire,
        "iat": now,
        "sub": str(user_id),
        "type": "password_reset",
        "pwd": _password_fingerprint(hashed_password),
    }
    return jwt.encode(to_encode, SECRET_KEY, algorithm=ALGORITHM)


def verify_password_reset_token(token: str) -> Optional[Tuple[str, str]]:
    try:
        payload = jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except jwt.InvalidTokenError:
        return None
    if payload.get("type") != "password_reset":
        return None
    user_id = payload.get("sub")
    pwd_fp = payload.get("pwd")
    if not user_id or not pwd_fp:
        return None
    return str(user_id), str(pwd_fp)


def password_fingerprint_matches(hashed_password: str, expected_fp: str) -> bool:
    return hmac.compare_digest(_password_fingerprint(hashed_password), expected_fp)


def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(security),
    db: Session = Depends(get_db),
):
    from app.models.user import User

    token = credentials.credentials
    try:
        payload = jwt.decode(
            token,
            SECRET_KEY,
            algorithms=[ALGORITHM],
            options={"require": ["exp", "sub"]},
        )
        token_type = payload.get("type")
        if token_type is not None and token_type != "access":
            raise HTTPException(status_code=401, detail="Invalid token type")
        user_id: str = payload.get("sub")
        if not user_id:
            raise HTTPException(status_code=401, detail="Invalid authentication credentials")
    except jwt.ExpiredSignatureError:
        raise HTTPException(status_code=401, detail="Your session has expired. Please sign in again.")
    except jwt.InvalidTokenError:
        raise HTTPException(status_code=401, detail="Invalid authentication token")

    try:
        user = db.query(User).filter(User.id == user_id).first()
    except SQLAlchemyError as exc:
        logger.error("Database error during token user lookup: %s", type(exc).__name__)
        raise HTTPException(
            status_code=503,
            detail="Authentication service is temporarily unavailable. Please try again shortly.",
        )

    if user is None:
        raise HTTPException(status_code=401, detail="User not found")
    if not user.is_active:
        raise HTTPException(status_code=403, detail="This account has been deactivated.")
    return user
