import logging
import os
import secrets
import smtplib
from email.message import EmailMessage

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError, SQLAlchemyError
from sqlalchemy.orm import Session

from app.core.security import (
    create_access_token,
    create_password_reset_token,
    get_current_user,
    get_password_hash,
    needs_password_rehash,
    password_fingerprint_matches,
    verify_password,
    verify_password_reset_token,
)
from app.db.database import get_db
from app.models.user import TierEnum, User
from app.schemas.user import (
    ForgotPasswordRequest,
    GoogleAuthRequest,
    MessageResponse,
    ResetPasswordRequest,
    Token,
    UserCreate,
    UserLogin,
    UserResponse,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/auth", tags=["auth"])

GOOGLE_CLIENT_ID = os.getenv("GOOGLE_CLIENT_ID", "").strip()
SMTP_HOST = os.getenv("SMTP_HOST", "").strip()
SMTP_PORT = int(os.getenv("SMTP_PORT", "587"))
SMTP_USER = os.getenv("SMTP_USER", "").strip()
SMTP_PASSWORD = os.getenv("SMTP_PASSWORD", "")
SMTP_FROM_EMAIL = os.getenv("SMTP_FROM_EMAIL", "").strip() or SMTP_USER


def _db_unavailable_exception(exc: Exception, action: str) -> HTTPException:
    logger.error("Database error during %s: %s", action, type(exc).__name__)
    return HTTPException(
        status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
        detail="Authentication service is temporarily unavailable. Please try again shortly.",
    )


def _get_frontend_base_url() -> str:
    raw = os.getenv("FRONTEND_URL", "https://automated-resume-rho.vercel.app")
    for origin in raw.split(","):
        cleaned = origin.strip().rstrip("/")
        if cleaned and not cleaned.startswith("http://localhost"):
            return cleaned
    return raw.split(",")[0].strip().rstrip("/")


def _send_reset_email(to_email: str, reset_url: str) -> None:
    msg = EmailMessage()
    msg["Subject"] = "Reset your ResumeForge AI password"
    msg["From"] = SMTP_FROM_EMAIL
    msg["To"] = to_email
    msg.set_content(
        "Hello,\n\n"
        "We received a request to reset your ResumeForge AI password.\n"
        f"Open the link below within 15 minutes to choose a new password:\n\n{reset_url}\n\n"
        "If you did not request this, you can safely ignore this email.\n"
    )
    with smtplib.SMTP(SMTP_HOST, SMTP_PORT, timeout=10) as server:
        server.starttls()
        server.login(SMTP_USER, SMTP_PASSWORD)
        server.send_message(msg)


def _verify_google_id_token(credential: str) -> dict:
    client_id = GOOGLE_CLIENT_ID or os.getenv("GOOGLE_CLIENT_ID", "").strip()
    if not client_id:
        logger.error("GOOGLE_CLIENT_ID is not configured on the backend.")
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google sign-in is not configured on the server yet.",
        )

    try:
        from google.auth.transport import requests as google_requests
        from google.oauth2 import id_token as google_id_token
    except ImportError as exc:
        logger.error("google-auth dependency is missing: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Google sign-in is temporarily unavailable on the server.",
        )

    try:
        claims = google_id_token.verify_oauth2_token(
            credential,
            google_requests.Request(),
            client_id,
        )
    except ValueError:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired Google sign-in token. Please try again.",
        )
    except Exception as exc:
        logger.error("Unexpected Google token verification failure: %s", type(exc).__name__)
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Unable to verify Google sign-in right now. Please try again shortly.",
        )

    issuer = claims.get("iss", "")
    if issuer not in ("accounts.google.com", "https://accounts.google.com"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid Google token issuer.",
        )

    if not claims.get("email") or not claims.get("email_verified"):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Your Google account email must be verified to sign in.",
        )

    return claims


@router.post("/register", response_model=Token, status_code=status.HTTP_201_CREATED)
def register(user_in: UserCreate, db: Session = Depends(get_db)):
    email = user_in.email.strip().lower()
    try:
        existing = db.query(User).filter(func.lower(User.email) == email).first()
        if existing:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="An account with this email already exists. Please sign in instead.",
            )

        user = User(
            email=email,
            hashed_password=get_password_hash(user_in.password),
            full_name=user_in.full_name,
            tier=TierEnum.free,
            is_active=True,
        )
        db.add(user)
        db.commit()
        db.refresh(user)
    except HTTPException:
        raise
    except IntegrityError:
        db.rollback()
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail="An account with this email already exists. Please sign in instead.",
        )
    except SQLAlchemyError as exc:
        db.rollback()
        raise _db_unavailable_exception(exc, "register")

    access_token = create_access_token(subject=user.id)
    return {"access_token": access_token, "token_type": "bearer"}


@router.post("/login", response_model=Token)
def login(user_in: UserLogin, db: Session = Depends(get_db)):
    email = user_in.email.strip().lower()
    try:
        user = db.query(User).filter(func.lower(User.email) == email).first()
    except SQLAlchemyError as exc:
        raise _db_unavailable_exception(exc, "login lookup")

    if not user or not verify_password(user_in.password, user.hashed_password):
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Incorrect email or password.",
        )

    if not user.is_active:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="This account has been deactivated.",
        )

    # Transparently upgrade legacy unsalted SHA-256 hashes to bcrypt on login
    if needs_password_rehash(user.hashed_password):
        try:
            user.hashed_password = get_password_hash(user_in.password)
            db.commit()
        except (SQLAlchemyError, ValueError) as exc:
            db.rollback()
            logger.warning("Failed to rehash legacy password on login: %s", type(exc).__name__)

    access_token = create_access_token(subject=user.id)
    return {"access_token": access_token, "token_type": "bearer"}


@router.post("/google", response_model=Token)
def google_auth(data: GoogleAuthRequest, db: Session = Depends(get_db)):
    """Authenticate with Google using cryptographically verified ID tokens."""
    claims = _verify_google_id_token(data.credential)
    email = claims["email"].strip().lower()
    name = (claims.get("name") or "").strip() or None

    try:
        user = db.query(User).filter(func.lower(User.email) == email).first()
        if not user:
            user = User(
                email=email,
                hashed_password=get_password_hash(secrets.token_urlsafe(32)),
                full_name=name,
                tier=TierEnum.free,
                is_active=True,
            )
            db.add(user)
            db.commit()
            db.refresh(user)
        elif not user.is_active:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="This account has been deactivated.",
            )
    except HTTPException:
        raise
    except IntegrityError:
        db.rollback()
        try:
            user = db.query(User).filter(func.lower(User.email) == email).first()
        except SQLAlchemyError as exc:
            raise _db_unavailable_exception(exc, "google auth retry")
        if not user:
            raise HTTPException(
                status_code=status.HTTP_409_CONFLICT,
                detail="Unable to complete Google sign-in. Please try again.",
            )
    except SQLAlchemyError as exc:
        db.rollback()
        raise _db_unavailable_exception(exc, "google auth")

    access_token = create_access_token(subject=user.id)
    return {"access_token": access_token, "token_type": "bearer"}


@router.post("/forgot-password", response_model=MessageResponse)
def forgot_password(data: ForgotPasswordRequest, db: Session = Depends(get_db)):
    if not (SMTP_HOST and SMTP_USER and SMTP_PASSWORD and SMTP_FROM_EMAIL):
        raise HTTPException(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            detail="Password reset emails are not configured yet. Please contact support or sign in with Google.",
        )

    email = data.email.strip().lower()
    generic_message = "If an account exists for that email, we have sent password reset instructions."
    try:
        user = db.query(User).filter(func.lower(User.email) == email).first()
    except SQLAlchemyError as exc:
        raise _db_unavailable_exception(exc, "forgot password lookup")

    if user and user.is_active:
        token = create_password_reset_token(user.id, user.hashed_password)
        reset_url = f"{_get_frontend_base_url()}/auth?mode=reset&token={token}"
        try:
            _send_reset_email(user.email, reset_url)
        except Exception as exc:
            logger.error("Failed to send password reset email: %s", type(exc).__name__)
            raise HTTPException(
                status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="Unable to send password reset email right now. Please try again shortly.",
            )

    return {"detail": generic_message}


@router.post("/reset-password", response_model=MessageResponse)
def reset_password(data: ResetPasswordRequest, db: Session = Depends(get_db)):
    parsed = verify_password_reset_token(data.token)
    if not parsed:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="This password reset link is invalid or has expired.",
        )

    user_id, pwd_fp = parsed
    try:
        user = db.query(User).filter(User.id == user_id).first()
        if not user or not user.is_active:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="This password reset link is invalid or has expired.",
            )
        if not password_fingerprint_matches(user.hashed_password, pwd_fp):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="This password reset link has already been used.",
            )
        user.hashed_password = get_password_hash(data.new_password)
        db.commit()
    except HTTPException:
        raise
    except SQLAlchemyError as exc:
        db.rollback()
        raise _db_unavailable_exception(exc, "reset password")

    return {"detail": "Your password has been reset successfully. You can now sign in."}


@router.post("/logout", response_model=MessageResponse)
def logout():
    return {"detail": "Logged out successfully."}


@router.get("/me", response_model=UserResponse)
def get_me(current_user: User = Depends(get_current_user)):
    return current_user
