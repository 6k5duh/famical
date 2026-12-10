"""Account management, device sessions and request authentication."""

import argparse
import getpass
import hashlib
import ipaddress
import math
import re
import secrets
import sqlite3
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from functools import wraps
from threading import Lock

from flask import Blueprint, abort, current_app, g, jsonify, request, session
from flask.sessions import SecureCookieSessionInterface
from werkzeug.exceptions import TooManyRequests
from werkzeug.security import check_password_hash, generate_password_hash

from .database import db

auth = Blueprint("auth", __name__)
LOGIN_WINDOW_SECONDS = 15 * 60
LOGIN_ACCOUNT_IP_LIMIT = 10
LOGIN_IP_LIMIT = 30
REMEMBER_DAYS = 90
NORMAL_DAYS = 7
SESSION_CLEANUP_INTERVAL = 3600
SESSION_CLEANUP_BATCH = 256
USERNAME_PATTERN = re.compile(r"[a-zA-Z0-9_.-]{1,40}")


@dataclass
class AuthState:
    dummy_hash: str
    next_cleanup: float = 0.0
    cleanup_lock: Lock = field(default_factory=Lock)


class CalendarSessionInterface(SecureCookieSessionInterface):
    def get_expiration_time(self, app, session):
        if session.permanent and "expires_at" in session:
            return datetime.fromtimestamp(session["expires_at"], timezone.utc)
        return super().get_expiration_time(app, session)


def register_auth(app):
    app.session_interface = CalendarSessionInterface()
    app.extensions["famical_auth"] = AuthState(
        generate_password_hash(secrets.token_hex(16))
    )
    app.register_blueprint(auth)


def bootstrap_admin():
    """Apply initial administrator credentials only while the database has no accounts."""
    with db() as connection:
        connection.execute("BEGIN IMMEDIATE")
        if connection.execute("SELECT 1 FROM users LIMIT 1").fetchone():
            return
        password = current_app.config.get("INITIAL_ADMIN_PASSWORD")
        if password is None:
            return
        if not password:
            raise ValueError(
                "Set INITIAL_ADMIN_PASSWORD in initial-admin.env before the first start (12-200 characters)."
            )
        username = current_app.config.get("INITIAL_ADMIN_USERNAME", "admin")
        name = current_app.config.get("INITIAL_ADMIN_NAME", "관리자")
        if (
            not USERNAME_PATTERN.fullmatch(username)
            or not 12 <= len(password) <= 200
            or not 1 <= len(name) <= 80
        ):
            raise ValueError(
                "Initial admin: username must be 1-40 ASCII letters/numbers/_.-, "
                "password 12-200 characters, name 1-80 characters."
            )
        connection.execute(
            "INSERT INTO users(username,name,password,admin) VALUES(?,?,?,1)",
            (username, name, generate_password_hash(password)),
        )


def session_digest(token):
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def forget_device(connection):
    token = session.get("device")
    if token:
        connection.execute(
            "DELETE FROM device_sessions WHERE digest=?", (session_digest(token),)
        )


def prune_expired_sessions():
    # At most one sweep per worker per interval, even when requests arrive together.
    state = current_app.extensions["famical_auth"]
    now = time.monotonic()
    if now < state.next_cleanup:
        return
    with state.cleanup_lock:
        if now < state.next_cleanup:
            return
        state.next_cleanup = now + SESSION_CLEANUP_INTERVAL
    try:
        with db() as connection:
            connection.execute("PRAGMA busy_timeout=0")
            connection.execute(
                """DELETE FROM device_sessions WHERE rowid IN (
                    SELECT rowid FROM device_sessions WHERE expires_at<=? ORDER BY expires_at LIMIT ?
                )""",
                (time.time(), SESSION_CLEANUP_BATCH),
            )
    except sqlite3.OperationalError:
        # Expiry is enforced on every lookup. Maintenance can wait for the next sweep.
        current_app.logger.warning(
            "Could not clean up expired device sessions", exc_info=True
        )


@auth.before_app_request
def check_device_session():
    if not request.path.startswith("/api/"):
        return
    prune_expired_sessions()
    g.current_user = None
    if "uid" not in session:
        return
    token = session.get("device")
    if token:
        with db() as connection:
            profile = connection.execute(
                """SELECT u.id, u.username, u.name, u.admin, u.shift_team, u.shift_on
                   FROM device_sessions AS s JOIN users AS u ON u.id=s.user_id
                   WHERE s.digest=? AND s.user_id=? AND s.expires_at>?""",
                (session_digest(token), session["uid"], time.time()),
            ).fetchone()
        if profile:
            g.current_user = dict(profile)
            return
    session.clear()


def user():
    return g.get("current_user")


def required(fn):
    @wraps(fn)
    def inner(*args, **kwargs):
        if not user():
            abort(401)
        return fn(*args, **kwargs)

    return inner


@auth.before_app_request
def csrf():
    if request.method in ("POST", "PUT", "DELETE"):
        if not secrets.compare_digest(
            request.headers.get("X-CSRF-Token", ""), session.get("csrf", "!")
        ):
            abort(403)


@auth.app_errorhandler(TooManyRequests)
def login_limited(error):
    minutes = math.ceil(error.retry_after / 60)
    return (
        jsonify(
            error=f"이 IP에서 로그인 시도가 많습니다. {minutes}분 후 다시 시도해 주세요."
        ),
        429,
        {"Retry-After": str(error.retry_after)},
    )


@auth.route("/api/users", methods=["GET", "POST"])
@required
def users():
    if not user()["admin"]:
        abort(403)
    if request.method == "GET":
        with db() as connection:
            rows = connection.execute(
                "SELECT id,username,name,admin FROM users ORDER BY id"
            ).fetchall()
        return jsonify([dict(row) for row in rows])
    data = request.get_json() or {}
    username = str(data.get("username", "")).strip()
    name = str(data.get("name", "")).strip()
    password = str(data.get("password", ""))
    admin = data.get("admin", False)
    if (
        not USERNAME_PATTERN.fullmatch(username)
        or not 1 <= len(name) <= 80
        or not 12 <= len(password) <= 200
        or type(admin) is not bool
    ):
        abort(400)
    try:
        with db() as connection:
            connection.execute(
                "INSERT INTO users(username,name,password,admin) VALUES(?,?,?,?)",
                (username, name, generate_password_hash(password), int(admin)),
            )
    except sqlite3.IntegrityError:
        return jsonify(error="이미 사용 중인 아이디입니다."), 409
    return jsonify(ok=True), 201


@auth.get("/api/me")
def me():
    session.setdefault("csrf", secrets.token_hex(32))
    return jsonify(user=user(), csrf=session["csrf"])


@auth.put("/api/preferences")
@required
def preferences():
    data = request.get_json() or {}
    team = data.get("shift_team")
    enabled = data.get("shift_on")
    if team not in ("A", "B", "none") or type(enabled) is not bool:
        abort(400)
    with db() as connection:
        connection.execute(
            "UPDATE users SET shift_team=?,shift_on=? WHERE id=?",
            (team, int(enabled), session["uid"]),
        )
    g.current_user.update(shift_team=team, shift_on=int(enabled))
    return jsonify(user=g.current_user)


def login_client_ip():
    peer = request.environ.get("werkzeug.proxy_fix.orig", {}).get("REMOTE_ADDR")
    for candidate in (request.remote_addr, peer):
        try:
            address = ipaddress.ip_address(candidate)
        except ValueError:
            continue
        if isinstance(address, ipaddress.IPv6Address):
            if address.scope_id is not None:
                continue
            address = address.ipv4_mapped or address
        return str(address)
    return "unknown"


def reserve_login_attempt(ip, username):
    # Reserve before hashing, but release SQLite's write lock during the password check.
    with db() as connection:
        connection.execute("BEGIN IMMEDIATE")
        now = time.time()
        connection.execute(
            "DELETE FROM login_attempts WHERE started <= ?",
            (now - LOGIN_WINDOW_SECONDS,),
        )
        attempts = connection.execute(
            "SELECT username, started FROM login_attempts WHERE ip=? ORDER BY started",
            (ip,),
        ).fetchall()
        account_attempts = [
            attempt for attempt in attempts if attempt["username"] == username
        ]
        full_windows = [
            rows[0]["started"]
            for rows, limit in (
                (attempts, LOGIN_IP_LIMIT),
                (account_attempts, LOGIN_ACCOUNT_IP_LIMIT),
            )
            if len(rows) >= limit
        ]
        if full_windows:
            retry_after = math.ceil(max(full_windows) + LOGIN_WINDOW_SECONDS - now)
            raise TooManyRequests(retry_after=retry_after)
        return connection.execute(
            "INSERT INTO login_attempts(ip,username,started) VALUES(?,?,?)",
            (ip, username, now),
        ).lastrowid


@auth.post("/api/login")
def login():
    data = request.get_json() or {}
    name = str(data.get("username", ""))[:80]
    now = time.time()
    remember = data.get("remember")
    if "remember" in data and type(remember) is not bool:
        abort(400)
    ip = login_client_ip()
    attempt_id = reserve_login_attempt(ip, name)
    with db() as connection:
        account = connection.execute(
            "SELECT * FROM users WHERE username=?", (name,)
        ).fetchone()
        stored_hash = (
            account["password"]
            if account
            else current_app.extensions["famical_auth"].dummy_hash
        )
        if (
            not check_password_hash(stored_hash, str(data.get("password", "")))
            or account is None
        ):
            return jsonify(error="아이디 또는 비밀번호가 맞지 않습니다."), 401
        connection.execute("DELETE FROM login_attempts WHERE id=?", (attempt_id,))
        # Earlier failures still count towards the IP total after a successful login.
        connection.execute(
            "UPDATE login_attempts SET username=NULL WHERE ip=? AND username=? AND id<?",
            (ip, name, attempt_id),
        )
        # Password reset may have raced the password check on this request.
        if not connection.execute(
            "SELECT 1 FROM users WHERE id=? AND password=?",
            (account["id"], stored_hash),
        ).fetchone():
            abort(401)
        forget_device(connection)
        token = secrets.token_urlsafe(32)
        lifetime_days = REMEMBER_DAYS if remember else NORMAL_DAYS
        expires_at = int(now) + lifetime_days * 86400
        connection.execute(
            "INSERT INTO device_sessions VALUES(?,?,?)",
            (session_digest(token), account["id"], expires_at),
        )
    session.clear()
    session.update(
        uid=account["id"],
        csrf=secrets.token_hex(32),
        device=token,
        expires_at=expires_at,
    )
    # API clients predating the checkbox retain their seven-day persistent cookie.
    session.permanent = remember is not False
    return jsonify(ok=True)


@auth.post("/api/logout")
def logout():
    with db() as connection:
        forget_device(connection)
    session.clear()
    return jsonify(ok=True)


@auth.post("/api/password")
@required
def password():
    data = request.get_json() or {}
    new = str(data.get("new", ""))
    if not 12 <= len(new) <= 200:
        abort(400)
    with db() as connection:
        account = connection.execute(
            "SELECT * FROM users WHERE id=?", (session["uid"],)
        ).fetchone()
        if not check_password_hash(account["password"], str(data.get("old", ""))):
            return jsonify(error="현재 비밀번호가 맞지 않습니다."), 400
        connection.execute(
            "UPDATE users SET password=? WHERE id=?",
            (generate_password_hash(new), session["uid"]),
        )
        connection.execute(
            "DELETE FROM device_sessions WHERE user_id=?", (session["uid"],)
        )
    session.clear()
    return jsonify(ok=True)


def run_account_cli():
    parser = argparse.ArgumentParser()
    parser.add_argument("command", choices=["add-user", "reset-password"])
    parser.add_argument("username")
    parser.add_argument("--name")
    parser.add_argument("--admin", action="store_true")
    args = parser.parse_args()
    if not USERNAME_PATTERN.fullmatch(args.username):
        parser.error("아이디는 영문·숫자·_.- 1~40자")
    password = getpass.getpass("새 비밀번호 (12자 이상): ")
    if not 12 <= len(password) <= 200:
        parser.error("비밀번호는 12~200자")
    if password != getpass.getpass("비밀번호 확인: "):
        parser.error("비밀번호 불일치")
    with db() as connection:
        if args.command == "add-user":
            connection.execute(
                "INSERT INTO users(username,name,password,admin) VALUES(?,?,?,?)",
                (
                    args.username,
                    args.name or args.username,
                    generate_password_hash(password),
                    int(args.admin),
                ),
            )
        else:
            updated = connection.execute(
                "UPDATE users SET password=? WHERE username=?",
                (generate_password_hash(password), args.username),
            )
            if not updated.rowcount:
                parser.error("사용자를 찾을 수 없습니다.")
            connection.execute(
                "DELETE FROM device_sessions WHERE user_id=(SELECT id FROM users WHERE username=?)",
                (args.username,),
            )
    print("완료")
