import os
import sqlite3
import subprocess
import sys
import tempfile
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
from unittest.mock import patch

from werkzeug.exceptions import TooManyRequests
from werkzeug.security import check_password_hash, generate_password_hash

from app import create_app
from calendar_holidays import holidays_for_year
from server import auth
from server import database
from server.database import SCHEMA_VERSION, db
from server.events import calendar_segments, occurrences


class CalendarAppTestCase(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.password_hash = generate_password_hash("strong-password-123")

    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.config = {
            "DATA_DIR": Path(directory.name),
            "TESTING": True,
            "INITIAL_ADMIN_PASSWORD": None,
            "TRUSTED_PROXY_HOPS": 0,
        }
        self.app = create_app(self.config)
        with self.app.app_context(), db() as con:
            con.executemany(
                "INSERT INTO users(username, name, password, admin) VALUES(?, ?, ?, ?)",
                [
                    (f"user{i}", f"가족{i}", self.password_hash, int(i == 0))
                    for i in range(4)
                ],
            )

    def client(self, i):
        c = self.app.test_client()
        token = c.get("/api/me").json["csrf"]
        r = c.post(
            "/api/login",
            json={"username": f"user{i}", "password": "strong-password-123"},
            headers={"X-CSRF-Token": token},
        )
        self.assertEqual(r.status_code, 200)
        token = c.get("/api/me").json["csrf"]
        return c, {"X-CSRF-Token": token}

    def event(self, **overrides):
        return {
            "title": "생일",
            "day": "2026-11-17",
            "clock": "",
            "note": "",
            "calendar_type": "solar",
            "annual": False,
            "leap": False,
            **overrides,
        }


class CalendarTest(CalendarAppTestCase):
    def test_login_limits_and_recovery(self):
        ip = "192.0.2.20"
        other_ip = "192.0.2.21"
        client = self.app.test_client()

        def login(name, address=ip, password="incorrect"):
            csrf = client.get("/api/me").json["csrf"]
            return client.post(
                "/api/login",
                json={"username": name, "password": password},
                headers={"X-CSRF-Token": csrf},
                environ_overrides={"REMOTE_ADDR": address},
            )

        # Small limits exercise the real login path without repeated expensive password checks.
        with (
            patch.object(auth, "LOGIN_ACCOUNT_IP_LIMIT", 2),
            patch.object(auth, "LOGIN_IP_LIMIT", 4),
        ):
            self.assertEqual(login("user1").status_code, 401)
            self.assertEqual(login("user1").status_code, 401)
            blocked = login("user1", password="strong-password-123")
            self.assertEqual(blocked.status_code, 429)
            self.assertTrue(0 < int(blocked.headers["Retry-After"]) <= 900)
            self.assertEqual(
                login("user1", other_ip, "strong-password-123").status_code, 200
            )
            self.assertEqual(login("user0").status_code, 401)
            self.assertEqual(
                login("user0", password="strong-password-123").status_code, 200
            )
            self.assertEqual(login("missing").status_code, 401)
            self.assertEqual(
                login("user2", password="strong-password-123").status_code, 429
            )
            with self.app.app_context(), db() as c:
                self.assertEqual(
                    c.execute(
                        "SELECT count(*) FROM login_attempts WHERE ip=?", (ip,)
                    ).fetchone()[0],
                    4,
                )
                c.execute(
                    "UPDATE login_attempts SET started=started-901 WHERE ip=?", (ip,)
                )
            self.assertEqual(
                login("user2", password="strong-password-123").status_code, 200
            )

    def test_login_client_address_direct_and_through_proxy(self):
        peer = "192.0.2.31"
        for hops, forwarded, expected in [
            ("0", "198.51.100.5", peer),
            ("1", "198.51.100.5, ::ffff:192.0.2.32", "192.0.2.32"),
            ("1", "invalid", peer),
            ("1", "", "192.0.2.31"),
        ]:
            with self.subTest(hops=hops, forwarded=forwarded):
                configured = create_app(
                    {**self.config, "TRUSTED_PROXY_HOPS": int(hops)}
                )
                client = configured.test_client()
                csrf = client.get("/api/me").json["csrf"]
                response = client.post(
                    "/api/login",
                    json={"username": "proxy-check", "password": "incorrect"},
                    headers={"X-CSRF-Token": csrf, "X-Forwarded-For": forwarded},
                    environ_overrides={"REMOTE_ADDR": peer},
                )
                self.assertEqual(response.status_code, 401)
                with self.app.app_context(), db() as c:
                    self.assertEqual(
                        c.execute(
                            "SELECT ip FROM login_attempts WHERE username='proxy-check'"
                        ).fetchone()[0],
                        expected,
                    )
                    c.execute("DELETE FROM login_attempts WHERE username='proxy-check'")

    def test_concurrent_login_reservations(self):
        barrier = Barrier(4)

        def reserve(i):
            barrier.wait(timeout=10)
            try:
                with self.app.app_context():
                    auth.reserve_login_attempt("192.0.2.41", str(i))
                return True
            except TooManyRequests:
                return False

        with (
            patch.object(auth, "LOGIN_IP_LIMIT", 2),
            ThreadPoolExecutor(max_workers=4) as pool,
        ):
            self.assertEqual(sum(pool.map(reserve, range(4))), 2)

    def test_lunar_picker_months(self):
        url = "/api/lunar-picker-month"
        self.assertEqual(
            self.app.test_client().get(url + "?month=2024-02").status_code, 401
        )
        client, _ = self.client(1)
        self.assertEqual(
            client.get(url + "?month=2024-02").json, {"first": "2024-03-10", "days": 30}
        )
        self.assertEqual(
            client.get(url + "?month=2024-02&leap=1").json, {"first": None, "days": 0}
        )
        self.assertEqual(
            client.get(url + "?month=2025-06&leap=1").json["first"], "2025-07-25"
        )
        self.assertEqual(
            client.get(url + "?month=2050-11").json, {"first": "2050-12-14", "days": 18}
        )
        self.assertEqual(
            client.get(url + "?month=2050-12").json, {"first": None, "days": 0}
        )
        self.assertEqual(client.get(url + "?month=2026-13").status_code, 400)

    def test_shared_and_authorization(self):
        anon = self.app.test_client()
        self.assertEqual(anon.get("/api/events?month=2026-11").status_code, 401)
        c, h = self.client(1)
        self.assertEqual(c.post("/api/events", json=self.event()).status_code, 403)
        self.assertEqual(
            c.post("/api/events", json=self.event(), headers=h).status_code, 200
        )
        rows = c.get("/api/events?month=2026-11").json
        eid = next(e["id"] for e in rows if e["title"] == "생일")
        uid = c.get("/api/me").json["user"]["id"]
        for i in range(4):
            other, oh = self.client(i)
            shared = other.get("/api/events?month=2026-11").json
            self.assertIn(eid, [e["id"] for e in shared])
            self.assertTrue(any(e["owner"] == uid for e in shared))
        other, oh = self.client(2)
        self.assertEqual(
            other.put(
                f"/api/events/{eid}", json=self.event(title="변경"), headers=oh
            ).status_code,
            403,
        )
        self.assertEqual(
            other.delete(f"/api/events/{eid}", headers=oh).status_code, 403
        )
        self.assertEqual(
            c.put(
                f"/api/events/{eid}", json=self.event(title="작성자 수정"), headers=h
            ).status_code,
            200,
        )
        admin, ah = self.client(0)
        self.assertEqual(
            admin.delete(f"/api/events/{eid}", headers=ah).status_code, 200
        )

    def test_lunar_and_annual(self):
        c, h = self.client(1)
        # 2026 lunar New Year is February 17; lunar February 30 is valid even when not a solar date.
        for d in [
            self.event(
                title="음력 설", day="2026-01-01", calendar_type="lunar", annual=True
            ),
            self.event(title="음력 2월30", day="2024-02-30", calendar_type="lunar"),
            self.event(title="윤년 생일", day="2024-02-29", annual=True),
        ]:
            self.assertEqual(c.post("/api/events", json=d, headers=h).status_code, 200)
        rows = c.get("/api/events?month=2026-02").json
        self.assertEqual(
            next(e for e in rows if e["title"] == "음력 설")["day"], "2026-02-17"
        )
        self.assertEqual(
            next(e for e in rows if e["title"] == "음력 설")["source_day"], "2026-01-01"
        )
        self.assertNotIn("윤년 생일", [e["title"] for e in rows])
        self.assertIn(
            "윤년 생일", [e["title"] for e in c.get("/api/events?month=2028-02").json]
        )
        self.assertEqual(
            next(
                e
                for e in c.get("/api/events?month=2027-02").json
                if e["title"] == "음력 설"
            )["day"],
            "2027-02-07",
        )
        moon = c.get("/api/lunar?month=2026-02").json
        self.assertEqual(moon["2026-02-17"], {"month": 1, "day": 1, "leap": False})
        self.assertEqual(
            c.post(
                "/api/events",
                json=self.event(day="2026-01-01", calendar_type="lunar", leap=True),
                headers=h,
            ).status_code,
            400,
        )
        self.assertEqual(
            c.post(
                "/api/events", json=self.event(day="2026-02-30"), headers=h
            ).status_code,
            400,
        )

    def test_xss_and_session(self):
        c, h = self.client(3)
        self.assertEqual(
            c.post(
                "/api/events",
                json=self.event(title="<script>alert(1)</script>"),
                headers=h,
            ).status_code,
            200,
        )
        r = c.get("/")
        self.assertIn("script-src 'self'", r.headers["Content-Security-Policy"])
        self.assertNotIn("<script>alert(1)</script>", r.text)
        self.assertEqual(c.post("/api/logout", headers=h).status_code, 200)
        self.assertEqual(c.get("/api/events?month=2026-11").status_code, 401)

    def test_leap_month_policy(self):
        e = self.event(day="2025-06-01", calendar_type="lunar", annual=1, leap=1)
        self.assertEqual(list(occurrences(e, 2025)), ["2025-07-25"])
        self.assertFalse(any(s.startswith("2026-") for s in occurrences(e, 2026)))

    def test_password(self):
        c, h = self.client(3)
        self.assertEqual(
            c.post(
                "/api/password",
                json={"old": "bad", "new": "another-strong-password"},
                headers=h,
            ).status_code,
            400,
        )

    def test_persistence(self):
        original, _ = self.client(1)
        reopened = create_app(self.config)
        self.assertEqual(reopened.secret_key, self.app.secret_key)
        restored = reopened.test_client()
        restored.set_cookie("session", original.get_cookie("session").value)
        self.assertEqual(restored.get("/api/me").json["user"]["username"], "user1")

    def test_factories_are_isolated(self):
        original, _ = self.client(1)
        with tempfile.TemporaryDirectory() as other_path:
            other = create_app({**self.config, "DATA_DIR": other_path})
            with other.app_context(), db() as con:
                self.assertEqual(
                    con.execute("SELECT count(*) FROM users").fetchone()[0], 0
                )
            self.assertNotEqual(other.secret_key, self.app.secret_key)
            self.assertIsNot(
                other.extensions["famical_auth"], self.app.extensions["famical_auth"]
            )
            self.assertIsNone(other.test_client().get("/api/me").json["user"])
            self.assertEqual(original.get("/api/me").json["user"]["username"], "user1")

    def test_import_does_not_initialize_server(self):
        # Import in a new interpreter so this assertion does not depend on test discovery order.
        unused_dir = self.config["DATA_DIR"] / "must-stay-absent"
        subprocess.run(
            [sys.executable, "-c", "import app"],
            cwd=Path(__file__).resolve().parent,
            env={
                **os.environ,
                "DATA_DIR": str(unused_dir),
                "INITIAL_ADMIN_PASSWORD": "",
            },
            check=True,
            capture_output=True,
        )
        self.assertFalse(unused_dir.exists())

    def test_private_visibility_and_mutation(self):
        owner, h = self.client(1)
        payload = self.event(
            title="개인 기간",
            day="2026-11-28",
            end_day="2026-12-03",
            visibility="private",
            color="blue",
        )
        self.assertEqual(
            owner.post("/api/events", json=payload, headers=h).status_code, 200
        )
        own = owner.get("/api/events?month=2026-12").json
        ev = next(e for e in own if e["title"] == "개인 기간")
        self.assertEqual(ev["end_day"], "2026-12-03")
        self.assertEqual(ev["color"], "blue")
        for i in (0, 2, 3):
            other, oh = self.client(i)
            self.assertNotIn(
                ev["id"], [e["id"] for e in other.get("/api/events?month=2026-12").json]
            )
            self.assertEqual(
                other.put(
                    f"/api/events/{ev['id']}", json=payload, headers=oh
                ).status_code,
                404,
            )
            self.assertEqual(
                other.delete(f"/api/events/{ev['id']}", headers=oh).status_code, 404
            )
        payload["visibility"] = "shared"
        self.assertEqual(
            owner.put(f"/api/events/{ev['id']}", json=payload, headers=h).status_code,
            200,
        )
        other, oh = self.client(2)
        self.assertIn(
            ev["id"], [e["id"] for e in other.get("/api/events?month=2026-12").json]
        )
        payload["visibility"] = "private"
        owner.put(f"/api/events/{ev['id']}", json=payload, headers=h)
        self.assertNotIn(
            ev["id"], [e["id"] for e in other.get("/api/events?month=2026-12").json]
        )

    def test_ranges_cross_month_and_year(self):
        c, h = self.client(1)
        cases = [
            self.event(
                title="연말 여행", day="2026-12-30", end_day="2027-01-03", annual=True
            ),
            self.event(
                title="음력 연말",
                day="2025-12-29",
                end_day="2026-01-02",
                calendar_type="lunar",
                annual=True,
            ),
        ]
        for d in cases:
            self.assertEqual(c.post("/api/events", json=d, headers=h).status_code, 200)
        jan = c.get("/api/events?month=2028-01").json
        e = next(e for e in jan if e["title"] == "연말 여행")
        self.assertEqual((e["day"], e["end_day"]), ("2027-12-30", "2028-01-03"))
        feb = c.get("/api/events?month=2026-02").json
        e = next(e for e in feb if e["title"] == "음력 연말")
        self.assertEqual((e["day"], e["end_day"]), ("2026-02-16", "2026-02-18"))
        self.assertFalse(
            any(
                e["title"] == "연말 여행"
                for e in c.get("/api/events?month=2028-02").json
            )
        )

    def test_company_calendar_weekdays(self):
        c, h = self.client(1)
        start, end = "2026-11-20", "2026-11-24"
        work = self.event(title="평일 교육", category="work", day=start, end_day=end)
        self.assertEqual(c.post("/api/events", json=work, headers=h).status_code, 200)
        rows = [
            r
            for r in c.get("/api/events?month=2026-11").json
            if r["title"] == work["title"]
        ]
        self.assertEqual(
            [
                (r["day"], r["end_day"], r["work_day_offset"], r["work_day_total"])
                for r in rows
            ],
            [(start, start, 0, 3), ("2026-11-23", end, 1, 3)],
        )
        self.assertEqual(
            {(r["source_day"], r["source_end_day"]) for r in rows}, {(start, end)}
        )
        self.assertEqual(len({r["id"] for r in rows}), 1)

        def segments(a, b):
            return list(calendar_segments(work, a, b))

        self.assertEqual(segments("2026-11-21", "2026-11-22"), [])
        self.assertEqual(
            segments("2026-11-21", "2026-11-21"),
            [{"day": "2026-11-21", "end_day": "2026-11-21"}],
        )
        holiday = segments("2026-12-26", "2027-01-03")
        self.assertEqual(
            [(r["day"], r["end_day"], r["work_day_total"]) for r in holiday],
            [("2026-12-28", "2027-01-01", 5)],
        )
        self.assertEqual(
            list(calendar_segments({"category": "family"}, start, end)),
            [{"day": start, "end_day": end}],
        )

    def test_range_validation_and_defaults(self):
        c, h = self.client(1)
        for d in [
            self.event(end_day="2026-11-16"),
            self.event(end_day="2028-01-01"),
            self.event(end_day="2026-02-30"),
            self.event(visibility="invalid"),
            self.event(color="invalid"),
        ]:
            self.assertEqual(c.post("/api/events", json=d, headers=h).status_code, 400)
        self.assertEqual(
            c.post(
                "/api/events", json=self.event(title="기본 공개"), headers=h
            ).status_code,
            200,
        )
        e = next(
            e
            for e in c.get("/api/events?month=2026-11").json
            if e["title"] == "기본 공개"
        )
        self.assertEqual(
            (e["day"], e["end_day"], e["visibility"], e["color"]),
            ("2026-11-17", "2026-11-17", "shared", "sage"),
        )

    def test_legacy_database_migration(self):
        with tempfile.TemporaryDirectory() as tmp:
            with sqlite3.connect(Path(tmp) / "calendar.db") as con:
                con.executescript("""
        CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT UNIQUE, name TEXT,
                           password TEXT, admin INTEGER DEFAULT 0);
        CREATE TABLE events(id INTEGER PRIMARY KEY, title TEXT, day TEXT,
                            clock TEXT, note TEXT, owner INTEGER);
        CREATE TABLE attempts(username TEXT PRIMARY KEY, count INTEGER, since REAL);
        INSERT INTO users VALUES(1, 'legacy', '기존 계정', 'hash', 0);
        INSERT INTO events VALUES(1, '기존 일정', '2026-11-17', '', '', 1);
        INSERT INTO attempts VALUES('legacy', 10, strftime('%s','now'));
    """)
            migrated = create_app({**self.config, "DATA_DIR": tmp})
            with migrated.app_context(), db() as con:
                row = con.execute("SELECT * FROM events").fetchone()
                self.assertEqual(
                    (
                        row["id"],
                        row["title"],
                        row["owner"],
                        row["end_day"],
                        row["visibility"],
                        row["color"],
                    ),
                    (1, "기존 일정", 1, row["day"], "shared", "sage"),
                )
                self.assertEqual(
                    con.execute("SELECT username FROM users").fetchone()[0], "legacy"
                )
                self.assertIsNone(
                    con.execute(
                        "SELECT name FROM sqlite_master WHERE name='attempts'"
                    ).fetchone()
                )
                self.assertEqual(
                    con.execute("SELECT count(*) FROM login_attempts").fetchone()[0], 0
                )
                self.assertEqual(
                    con.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION
                )

    def test_future_schema_is_left_intact(self):
        path = self.config["DATA_DIR"] / "calendar.db"
        with sqlite3.connect(path) as con:
            con.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
        with self.assertRaisesRegex(
            RuntimeError, "Unsupported calendar.db user_version"
        ):
            create_app(self.config)
        with sqlite3.connect(path) as con:
            self.assertEqual(
                con.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION + 1
            )
            self.assertEqual(con.execute("SELECT count(*) FROM users").fetchone()[0], 4)

    def test_failed_migration_rolls_back_schema_and_version(self):
        with tempfile.TemporaryDirectory() as tmp:
            config = {**self.config, "DATA_DIR": tmp}
            path = Path(tmp) / "calendar.db"

            def fail_after_create(connection):
                original[0](connection)
                raise sqlite3.OperationalError("migration test failure")

            original = database.MIGRATIONS
            with patch.object(
                database, "MIGRATIONS", (fail_after_create, *original[1:])
            ):
                with self.assertRaisesRegex(sqlite3.OperationalError, "migration test"):
                    create_app(config)
            with sqlite3.connect(path) as con:
                self.assertEqual(con.execute("PRAGMA user_version").fetchone()[0], 0)
                self.assertEqual(
                    con.execute("SELECT name FROM sqlite_schema").fetchall(), []
                )
            retried = create_app(config)
            with retried.app_context(), db() as con:
                self.assertEqual(
                    con.execute("PRAGMA user_version").fetchone()[0], SCHEMA_VERSION
                )

    def test_admin_user_management(self):
        admin, h = self.client(0)
        family, fh = self.client(1)
        payload = {
            "username": "newmember",
            "name": "추가 가족",
            "password": "another-test-password-123",
            "admin": False,
        }
        self.assertEqual(family.get("/api/users").status_code, 403)
        self.assertEqual(
            family.post("/api/users", json=payload, headers=fh).status_code, 403
        )
        self.assertEqual(
            admin.post(
                "/api/users", json={**payload, "password": "short"}, headers=h
            ).status_code,
            400,
        )
        self.assertEqual(
            admin.post("/api/users", json=payload, headers=h).status_code, 201
        )
        self.assertEqual(
            admin.post("/api/users", json=payload, headers=h).status_code, 409
        )
        rows = admin.get("/api/users").json
        self.assertTrue(any(u["username"] == "newmember" for u in rows))
        self.assertTrue(all("password" not in u for u in rows))
        new = self.app.test_client()
        token = new.get("/api/me").json["csrf"]
        self.assertEqual(
            new.post(
                "/api/login",
                json={"username": payload["username"], "password": payload["password"]},
                headers={"X-CSRF-Token": token},
            ).status_code,
            200,
        )

    def test_initial_admin_bootstrap(self):
        with tempfile.TemporaryDirectory() as directory:
            config = {
                **self.config,
                "DATA_DIR": directory,
                "INITIAL_ADMIN_USERNAME": "initialadmin",
                "INITIAL_ADMIN_NAME": "첫 관리자",
            }
            for pw in ("test-initial-password-123", "changed-env-password-456"):
                configured = create_app({**config, "INITIAL_ADMIN_PASSWORD": pw})
                with configured.app_context(), db() as con:
                    admin = con.execute("SELECT * FROM users").fetchone()
                    self.assertEqual(admin["username"], "initialadmin")
                    self.assertEqual(admin["admin"], 1)
                    self.assertTrue(
                        check_password_hash(
                            admin["password"], "test-initial-password-123"
                        )
                    )
        with tempfile.TemporaryDirectory() as empty:
            with self.assertRaisesRegex(ValueError, "INITIAL_ADMIN_PASSWORD"):
                create_app(
                    {**self.config, "DATA_DIR": empty, "INITIAL_ADMIN_PASSWORD": ""}
                )

    def test_holiday_calendar(self):
        client, _ = self.client(1)

        def month(value):
            return client.get("/api/holidays?month=" + value).json

        plan = holidays_for_year(2027)
        self.assertEqual(
            {d for d, label in plan.items() if label == "중복휴일"},
            {
                "2027-" + suffix
                for suffix in (
                    "02-10",
                    "05-03",
                    "07-19",
                    "07-26",
                    "08-16",
                    "10-04",
                    "10-11",
                    "12-27",
                )
            },
        )
        self.assertEqual(month("2027-02")["2027-02-09"], "설날 대체공휴일")
        self.assertEqual(month("2027-05")["2027-05-13"], "부처님오신날")
        self.assertEqual(month("2027-09")["2027-09-15"], "추석")
        self.assertEqual(month("2027-07")["2027-07-17"], "제헌절")
        self.assertEqual(month("2027-07")["2027-07-25"], "노조창립일")
        self.assertEqual(
            [plan[f"2027-08-{d:02}"] for d in range(2, 7)], ["하기휴무"] * 5
        )
        self.assertEqual(plan["2027-12-29"], "회사창립일")
        self.assertNotIn("2028-12-29", month("2028-12"))
        self.assertEqual(month("2028-01")["2028-01-27"], "설날")
        self.assertEqual(client.get("/api/holidays?month=2027-00").status_code, 400)

    def test_remembered_device_lifetime_and_revocation(self):
        def sign_in(remember):
            client = self.app.test_client()
            csrf = client.get("/api/me").json["csrf"]
            r = client.post(
                "/api/login",
                json={
                    "username": "user2",
                    "password": "strong-password-123",
                    "remember": remember,
                },
                headers={"X-CSRF-Token": csrf},
            )
            self.assertEqual(r.status_code, 200)
            return client, client.get_cookie("session")

        device, cookie = sign_in(True)
        self.assertAlmostEqual(
            cookie.expires.timestamp() - time.time(), 90 * 86400, delta=5
        )
        self.assertTrue(cookie.http_only and cookie.secure)
        another, other_cookie = sign_in(False)
        self.assertIsNone(other_cookie.expires)
        replay = self.app.test_client()
        replay.set_cookie("session", cookie.value)
        with patch("time.time", return_value=time.time() + 8 * 86400):
            self.assertEqual(replay.get("/api/me").json["user"]["username"], "user2")
            self.assertIsNone(another.get("/api/me").json["user"])
        with patch("time.time", return_value=time.time() + 91 * 86400):
            self.assertIsNone(replay.get("/api/me").json["user"])
        second, _ = sign_in(True)
        csrf = device.get("/api/me").json["csrf"]
        self.assertEqual(
            device.post("/api/logout", headers={"X-CSRF-Token": csrf}).status_code, 200
        )
        replay.set_cookie("session", cookie.value)
        self.assertIsNone(replay.get("/api/me").json["user"])
        self.assertEqual(second.get("/api/me").json["user"]["username"], "user2")

    def test_password_change_revokes_other_device(self):
        first, headers = self.client(2)
        other, _ = self.client(2)
        result = first.post(
            "/api/password",
            json={"old": "strong-password-123", "new": "changed-for-this-test"},
            headers=headers,
        )
        self.assertEqual(result.status_code, 200)
        self.assertIsNone(other.get("/api/me").json["user"])

    def test_category_preserved_with_legacy_clients_and_privacy(self):
        owner, auth = self.client(1)
        other, _ = self.client(2)
        legacy = self.event(title="분류 검증 일정", visibility="private")
        self.assertEqual(
            owner.post("/api/events", json=legacy, headers=auth).status_code, 200
        )
        month = "/api/events?month=2026-11"
        event = next(e for e in owner.get(month).json if e["title"] == legacy["title"])
        self.assertEqual(event["category"], "family")
        url = f"/api/events/{event['id']}"
        for data, code in [
            ({**legacy, "category": "work"}, 200),
            (legacy, 200),
            ({**legacy, "category": "bad"}, 400),
        ]:
            self.assertEqual(owner.put(url, json=data, headers=auth).status_code, code)
        updated = next(e for e in owner.get(month).json if e["id"] == event["id"])
        self.assertEqual(updated["category"], "work")
        self.assertFalse(any(e["id"] == event["id"] for e in other.get(month).json))

    def test_bulk_creation_is_atomic_and_keeps_private_work_defaults_from_client(self):
        owner, auth = self.client(1)
        other, _ = self.client(2)
        payload = {
            "day": "2026-11-20",
            "category": "work",
            "visibility": "private",
            "entries": [
                {"title": "간편 회의", "clock": "14:00"},
                {"title": "간편 검토", "clock": ""},
            ],
        }
        endpoint = "/api/events"
        month = endpoint + "?month=2026-11"

        def named(client):
            return [
                event
                for event in client.get(month).json
                if event["title"].startswith("간편 ")
            ]

        invalid = {**payload, "entries": [payload["entries"][0], {"title": "  "}]}
        self.assertEqual(
            owner.post(endpoint, json=invalid, headers=auth).status_code, 400
        )
        self.assertEqual(named(owner), [])
        self.assertEqual(
            owner.post(endpoint, json=payload, headers=auth).status_code, 200
        )
        events = named(owner)
        self.assertEqual(
            {(e["title"], e["clock"]) for e in events},
            {("간편 회의", "14:00"), ("간편 검토", "")},
        )
        self.assertTrue(
            all(
                e["category"] == "work" and e["visibility"] == "private" for e in events
            )
        )
        self.assertEqual(named(other), [])

    def test_version_identification(self):
        version = (
            Path(__file__).with_name("VERSION").read_text(encoding="utf-8").strip()
        )
        c = self.app.test_client()
        r = c.get("/")
        self.assertIn(f"달력 v{version}", r.text)
        self.assertIn(f"?v={version}", r.text)
        self.assertEqual(r.headers["Cache-Control"], "no-store")
        self.assertEqual(r.headers["X-Famical-Version"], version)
        self.assertEqual(c.get("/api/version").json, {"version": version})

    def test_session_uses_one_identity_query_per_request(self):
        client, _ = self.client(1)
        queries = []
        connect = sqlite3.connect

        def trace_connect(*args, **kwargs):
            connection = connect(*args, **kwargs)
            connection.set_trace_callback(queries.append)
            return connection

        with patch.object(sqlite3, "connect", side_effect=trace_connect):
            self.assertEqual(
                client.get("/api/native-sync").json["user"]["username"], "user1"
            )
            reads = [
                q.lower() for q in queries if q.lstrip().lower().startswith("select")
            ]
            identity = [q for q in reads if "device_sessions" in q or "from users" in q]
            self.assertEqual(len(identity), 1)
            self.assertIn("device_sessions", identity[0])
            self.assertIn("users", identity[0])
            queries.clear()
            self.assertIsNone(self.app.test_client().get("/api/me").json["user"])
            self.assertFalse(
                any(q.lstrip().lower().startswith("select") for q in queries)
            )

    def test_session_cleanup_without_login(self):
        client, _ = self.client(3)
        with self.app.app_context(), db() as c:
            uid = c.execute("SELECT id FROM users WHERE username='user3'").fetchone()[0]
            c.executemany(
                "INSERT INTO device_sessions VALUES(?,?,?)",
                [(f"test-expired-{i}", uid, 1) for i in range(3)],
            )

        def remaining():
            with self.app.app_context(), db() as c:
                return c.execute(
                    "SELECT count(*) FROM device_sessions WHERE digest LIKE 'test-expired-%'"
                ).fetchone()[0]

        with (
            patch.object(self.app.extensions["famical_auth"], "next_cleanup", 0),
            patch.object(auth, "SESSION_CLEANUP_BATCH", 2),
        ):
            self.assertEqual(client.get("/api/me").json["user"]["id"], uid)
            self.assertEqual(remaining(), 1)
            self.app.test_client().get("/api/version")
            self.assertEqual(remaining(), 1)
            with patch(
                "time.monotonic",
                return_value=time.monotonic() + auth.SESSION_CLEANUP_INTERVAL + 1,
            ):
                self.app.test_client().get("/api/version")
                self.assertEqual(remaining(), 0)
            self.assertEqual(client.get("/api/me").json["user"]["id"], uid)

    def test_account_shift_preferences_survive_login_and_other_devices(self):
        owner, h = self.client(2)
        for team in ("B", "none"):
            r = owner.put(
                "/api/preferences",
                json={"shift_team": team, "shift_on": True},
                headers=h,
            )
            self.assertEqual(r.status_code, 200)
            self.assertEqual(r.json["user"]["shift_team"], team)
            another, _ = self.client(2)
            self.assertEqual(another.get("/api/me").json["user"]["shift_team"], team)
        self.assertEqual(
            owner.put(
                "/api/preferences",
                json={"shift_team": "none", "shift_on": False},
                headers=h,
            ).status_code,
            200,
        )
        self.assertEqual(
            owner.put(
                "/api/preferences",
                json={"shift_team": "C", "shift_on": True},
                headers=h,
            ).status_code,
            400,
        )
        self.assertEqual(
            owner.put(
                "/api/preferences",
                json={"shift_team": "A", "shift_on": "false"},
                headers=h,
            ).status_code,
            400,
        )
        self.assertEqual(
            owner.put(
                "/api/preferences", json={"shift_team": "A", "shift_on": True}
            ).status_code,
            403,
        )
        self.assertEqual(
            self.client(1)[0].get("/api/me").json["user"]["shift_team"], "A"
        )
        owner.post("/api/logout", headers=h)
        again, _ = self.client(2)
        self.assertEqual(again.get("/api/me").json["user"]["shift_on"], 0)

    def sync_client(self):
        c, h = self.client(1)
        token = "test-calendar-connection-123"
        r = c.post(
            "/api/calendar-sync/connection",
            json={
                "connection": token,
                "label": "테스트 캘린더",
                "visibility": "private",
            },
            headers=h,
        )
        self.assertEqual(r.status_code, 200)
        return c, h, token

    def sync_item(self, c, h, token, key, action, **extra):
        return c.post(
            "/api/calendar-sync/item",
            json={
                "connection": token,
                "external_key": key,
                "action": action,
                "native_hash": "a" * 64,
                **extra,
            },
            headers=h,
        )

    def snapshot(self, c, token):
        return c.get(
            f"/api/calendar-sync?connection={token}&from=2026-01-01&to=2027-01-01"
        ).json

    def test_sync_import_retry_privacy_and_tombstone(self):
        c, h, token = self.sync_client()
        key = "n:1001"
        payload = self.event(title="휴대전화 원본", end_day="2026-11-19")
        r = self.sync_item(c, h, token, key, "import", event=payload)
        self.assertEqual(r.status_code, 200)
        e = r.json["event"]
        self.assertEqual(e["visibility"], "private")
        self.assertEqual(e["owner"], c.get("/api/me").json["user"]["id"])
        r = self.sync_item(
            c, h, token, key, "import", event={**payload, "title": "재시도 변경 금지"}
        )
        self.assertEqual(r.json["event"]["id"], e["id"])
        self.assertEqual(r.json["event"]["title"], "휴대전화 원본")
        other, oh = self.client(0)
        self.assertNotIn(
            e["id"], [v["id"] for v in other.get("/api/events?month=2026-11").json]
        )
        self.assertEqual(
            self.sync_item(
                c, h, token, key, "update", revision="stale", event=payload
            ).status_code,
            409,
        )
        updated = self.sync_item(
            c,
            h,
            token,
            key,
            "update",
            revision=e["revision"],
            event={**payload, "title": "휴대전화 수정", "visibility": "shared"},
        )
        self.assertEqual(updated.status_code, 200)
        self.assertEqual(updated.json["event"]["visibility"], "private")
        e = updated.json["event"]
        self.assertEqual(c.delete(f"/api/events/{e['id']}", headers=h).status_code, 200)
        link = next(
            v for v in self.snapshot(c, token)["links"] if v["external_key"] == key
        )
        self.assertIsNone(link["event"])
        r = self.sync_item(c, h, token, key, "import", event=payload)
        self.assertIsNone(r.json["event"])

    def test_sync_web_edits_conflicts_and_native_deletion(self):
        c, h, token = self.sync_client()
        key = "n:1002"
        e = self.sync_item(
            c, h, token, key, "import", event=self.event(title="서로 수정")
        ).json["event"]
        web = self.event(title="웹 수정 우선 확인", visibility="private")
        self.assertEqual(
            c.put(f"/api/events/{e['id']}", json=web, headers=h).status_code, 200
        )
        self.assertEqual(
            self.sync_item(
                c, h, token, key, "delete", revision=e["revision"]
            ).status_code,
            409,
        )
        self.assertEqual(
            self.sync_item(
                c,
                h,
                token,
                key,
                "update",
                revision=e["revision"],
                event=self.event(title="오래된 수정"),
            ).status_code,
            409,
        )
        current = next(
            v["event"]
            for v in self.snapshot(c, token)["links"]
            if v["external_key"] == key
        )
        self.assertEqual(current["title"], "웹 수정 우선 확인")
        self.assertEqual(
            self.sync_item(
                c,
                h,
                token,
                key,
                "checkpoint",
                revision=current["revision"],
                native_hash="b" * 64,
            ).status_code,
            200,
        )
        self.assertEqual(
            self.sync_item(
                c, h, token, key, "delete", revision=current["revision"]
            ).status_code,
            200,
        )
        self.assertIsNone(
            next(
                v["event"]
                for v in self.snapshot(c, token)["links"]
                if v["external_key"] == key
            )
        )

    def test_sync_owner_scope_connection_and_csrf(self):
        c, h, token = self.sync_client()
        other, oh = self.client(2)
        self.assertEqual(
            other.get(
                f"/api/calendar-sync?connection={token}&from=2026-01-01&to=2026-12-31"
            ).status_code,
            409,
        )
        self.assertEqual(c.post("/api/calendar-sync/item", json={}).status_code, 403)
        self.assertEqual(
            c.post(
                "/api/calendar-sync/connection",
                json={"connection": "another-device-12345", "label": "다른 기기"},
                headers=h,
            ).status_code,
            409,
        )
        other.post(
            "/api/events", json=self.event(title="다른 사람의 공유 일정"), headers=oh
        )
        foreign = next(
            e
            for e in c.get("/api/events?month=2026-11").json
            if e["title"] == "다른 사람의 공유 일정"
        )
        self.assertNotIn(
            foreign["id"], [e["id"] for e in self.snapshot(c, token)["events"]]
        )
        self.assertEqual(
            self.sync_item(
                c, h, token, "n:1003", "attach", event_id=foreign["id"], revision="x"
            ).status_code,
            409,
        )
        self.assertEqual(
            c.get(
                f"/api/calendar-sync?connection={token}&from=2026-01-01&to=2029-12-31"
            ).status_code,
            400,
        )

    def test_sync_recurring_occurrences_are_source_editable_only(self):
        c, h, token = self.sync_client()
        key = "r:2001:1794870000000"
        e = self.sync_item(
            c, h, token, key, "import", event=self.event(title="반복 발생일")
        ).json["event"]
        self.assertEqual(e["sync_readonly"], 1)
        self.assertEqual(
            c.put(
                f"/api/events/{e['id']}",
                json=self.event(title="잘못된 수정"),
                headers=h,
            ).status_code,
            409,
        )
        self.assertEqual(c.delete(f"/api/events/{e['id']}", headers=h).status_code, 409)
        self.assertEqual(
            self.sync_item(
                c,
                h,
                token,
                key,
                "update",
                revision=e["revision"],
                event=self.event(title="원본에서 바뀜"),
            ).status_code,
            200,
        )

    def test_sync_lunar_projection_preserves_rule(self):
        c, h, token = self.sync_client()
        c.post(
            "/api/events",
            json=self.event(
                title="연동 음력 설",
                day="2026-01-01",
                calendar_type="lunar",
                annual=True,
            ),
            headers=h,
        )
        e = next(
            v for v in self.snapshot(c, token)["events"] if v["title"] == "연동 음력 설"
        )
        self.assertTrue(e["projection"])
        self.assertEqual(e["day"], "2026-02-17")
        r = self.sync_item(
            c,
            h,
            token,
            "n:1004",
            "attach",
            event_id=e["id"],
            revision=e["revision"],
            projection_day=e["day"],
        )
        self.assertEqual(r.status_code, 200)
        self.assertEqual(
            self.sync_item(
                c,
                h,
                token,
                "n:1004",
                "update",
                revision=e["revision"],
                event=self.event(title="음력 규칙 훼손 금지"),
            ).status_code,
            409,
        )
        with self.app.app_context(), db() as con:
            raw = con.execute("SELECT * FROM events WHERE id=?", (e["id"],)).fetchone()
            self.assertEqual(
                (raw["day"], raw["calendar_type"], raw["annual"]),
                ("2026-01-01", "lunar", 1),
            )

    def test_sync_explicit_restore_and_rebind_after_delete_conflicts(self):
        c, h, token = self.sync_client()
        key = "n:1100"
        payload = self.event(title="삭제 충돌 복구")
        event = self.sync_item(c, h, token, key, "import", event=payload).json["event"]
        c.delete(f"/api/events/{event['id']}", headers=h)
        self.assertEqual(
            self.sync_item(
                c, h, token, key, "restore", revision="stale", event=payload
            ).status_code,
            409,
        )
        restored = self.sync_item(
            c, h, token, key, "restore", revision=event["revision"], event=payload
        )
        self.assertEqual(restored.status_code, 200)
        self.assertNotEqual(restored.json["event"]["id"], event["id"])
        event = restored.json["event"]
        self.assertEqual(event["visibility"], "private")
        rebound = self.sync_item(
            c,
            h,
            token,
            "n:1101",
            "rebind",
            replaces_key=key,
            event_id=event["id"],
            revision=event["revision"],
        )
        self.assertEqual(rebound.status_code, 200)
        links = {v["external_key"]: v for v in self.snapshot(c, token)["links"]}
        self.assertIsNone(links[key]["event"])
        self.assertEqual(links["n:1101"]["event"]["id"], event["id"])


if __name__ == "__main__":
    unittest.main()
