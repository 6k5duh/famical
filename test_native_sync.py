import uuid
from concurrent.futures import ThreadPoolExecutor

from server.events import EVENT_COLORS
from test_app import CalendarAppTestCase


class NativeSyncTest(CalendarAppTestCase):
    def wire(self, event=None, **kw):
        return dict(
            operation=str(uuid.uuid4()),
            creation_key=str(uuid.uuid4()),
            action="save",
            event=event or self.event(),
            **kw,
        )

    def test_native_retry_conflict_private_and_snapshot(self):
        client, headers = self.client(1)
        other, oh = self.client(2)
        payload = self.wire(
            self.event(title="오프라인 교육", category="work", visibility="private")
        )
        result = client.post("/api/native-sync", json=payload, headers=headers)
        self.assertEqual(result.status_code, 200)
        event = result.json["event"]
        self.assertIs(type(event["annual"]), bool)
        self.assertEqual(
            client.post("/api/native-sync", json=payload, headers=headers).json[
                "event"
            ]["id"],
            event["id"],
        )
        rows = client.get("/api/native-sync").json
        self.assertEqual(sum(e["id"] == event["id"] for e in rows["events"]), 1)
        self.assertNotIn(
            event["id"], [e["id"] for e in other.get("/api/native-sync").json["events"]]
        )
        self.assertTrue(
            client.get("/api/native-sync?version=" + rows["version"]).json["unchanged"]
        )
        self.assertNotIn("password", rows["user"])
        changed = self.event(title="웹 수정", category="work", visibility="private")
        self.assertEqual(
            client.put(
                "/api/events/" + str(event["id"]), json=changed, headers=headers
            ).status_code,
            200,
        )
        write = self.wire(
            self.event(title="기기 수정"), id=event["id"], revision=event["revision"]
        )
        conflict = client.post("/api/native-sync", json=write, headers=headers).json
        self.assertTrue(conflict["conflict"])
        self.assertEqual(conflict["current"]["title"], "웹 수정")
        write["revision"] = conflict["current"]["revision"]
        updated = client.post("/api/native-sync", json=write, headers=headers).json[
            "event"
        ]
        self.assertEqual(updated["title"], "기기 수정")
        denied = other.post(
            "/api/native-sync",
            json=self.wire(id=updated["id"], revision=updated["revision"]),
            headers=oh,
        )
        self.assertEqual(denied.status_code, 403)
        deletion = dict(
            operation=str(uuid.uuid4()),
            action="delete",
            id=updated["id"],
            revision=updated["revision"],
        )
        self.assertIsNone(
            client.post("/api/native-sync", json=deletion, headers=headers).json[
                "event"
            ]
        )
        self.assertTrue(
            client.post("/api/native-sync", json=deletion, headers=headers).json["ok"]
        )
        self.assertTrue(
            client.post(
                "/api/native-sync",
                json=self.wire(id=updated["id"], revision=updated["revision"]),
                headers=headers,
            ).json["conflict"]
        )
        self.assertIsNone(
            client.post("/api/native-sync", json=payload, headers=headers).json["event"]
        )

    def test_native_validation_and_operation_reuse(self):
        client, headers = self.client(1)
        payload = self.wire(self.event(day="2026-02-30"))
        self.assertEqual(
            client.post("/api/native-sync", json=payload, headers=headers).status_code,
            400,
        )
        payload = self.wire(self.event(title="첫 전송"))
        self.assertTrue(
            client.post("/api/native-sync", json=payload, headers=headers).json["ok"]
        )
        payload["event"]["title"] = "다른 전송"
        self.assertEqual(
            client.post("/api/native-sync", json=payload, headers=headers).status_code,
            409,
        )

    def test_native_concurrent_retry_is_atomic(self):
        client, headers = self.client(1)
        cookie = client.get_cookie("session").value
        payload = self.wire(self.event(title="동시 재전송"))

        def send(_):
            duplicate = self.app.test_client()
            duplicate.set_cookie("session", cookie)
            response = duplicate.post("/api/native-sync", json=payload, headers=headers)
            self.assertEqual(response.status_code, 200)
            return response.json["event"]["id"]

        with ThreadPoolExecutor(max_workers=2) as pool:
            ids = list(pool.map(send, range(2)))
        self.assertEqual(ids[0], ids[1])
        self.assertEqual(
            sum(
                e["id"] == ids[0] for e in client.get("/api/native-sync").json["events"]
            ),
            1,
        )

    def test_changed_draft_after_lost_create_response_cannot_duplicate(self):
        client, headers = self.client(1)
        first = self.wire(self.event(title="응답 손실 전"))
        event = client.post("/api/native-sync", json=first, headers=headers).json[
            "event"
        ]
        changed = self.wire(self.event(title="응답 손실 후 수정"))
        changed["creation_key"] = first["creation_key"]
        result = client.post("/api/native-sync", json=changed, headers=headers).json
        self.assertTrue(result["conflict"])
        self.assertEqual(result["current"]["id"], event["id"])
        changed.update(operation=str(uuid.uuid4()), action="delete")
        self.assertTrue(
            client.post("/api/native-sync", json=changed, headers=headers).json[
                "conflict"
            ]
        )
        client.delete("/api/events/" + str(event["id"]), headers=headers)
        self.assertIsNone(
            client.post("/api/native-sync", json=changed, headers=headers).json[
                "current"
            ]
        )
        fresh = self.wire()
        fresh["action"] = "delete"
        self.assertTrue(
            client.post("/api/native-sync", json=fresh, headers=headers).json["ok"]
        )
        self.assertTrue(
            client.post(
                "/api/native-sync",
                json={**fresh, "action": "save", "operation": str(uuid.uuid4())},
                headers=headers,
            ).json["conflict"]
        )

    def test_all_event_colors_roundtrip_without_calendar_backgrounds(self):
        client, headers = self.client(1)
        backgrounds = {
            "#f7efbb",
            "#dce9d8",
            "#f3dfe1",
            "#fbe5e4",
            "#ffffff",
            "#293350",
            "#18404f",
            "#392d39",
            "#16344a",
            "#10283a",
        }
        palette = EVENT_COLORS
        self.assertEqual(len(palette), 16)
        self.assertFalse(backgrounds & {entry["hex"] for entry in palette})
        for entry in palette:
            payload = self.wire(
                self.event(title="색상 " + entry["id"], color=entry["id"])
            )
            result = client.post("/api/native-sync", json=payload, headers=headers)
            self.assertEqual(result.status_code, 200)
            self.assertEqual(result.json["event"]["color"], entry["id"])
        self.assertEqual(
            client.post(
                "/api/events", json=self.event(color="#f7efbb"), headers=headers
            ).status_code,
            400,
        )

    def test_personal_events_only_visible_to_authenticated_owner(self):
        owner, headers = self.client(1)
        member, mh = self.client(2)
        admin, ah = self.client(0)
        uid = owner.get("/api/me").json["user"]["id"]
        personal = self.event(category="personal", visibility="shared", owner=uid + 1)
        event = owner.post(
            "/api/native-sync", json=self.wire(personal), headers=headers
        ).json["event"]
        eid = event["id"]
        self.assertEqual(
            (event["owner"], event["visibility"], event["category"]),
            (uid, "private", "personal"),
        )
        route = f"/api/events/{eid}"
        month = "/api/events?month=2026-11"
        self.assertIn(eid, [row["id"] for row in owner.get(month).json])
        for client, h in [(member, mh), (admin, ah)]:
            self.assertNotIn(eid, [row["id"] for row in client.get(month).json])
            self.assertNotIn(
                eid,
                [row["id"] for row in client.get("/api/native-sync").json["events"]],
            )
            self.assertEqual(
                client.put(route, json=self.event(), headers=h).status_code, 404
            )
            self.assertEqual(client.delete(route, headers=h).status_code, 404)
            result = client.post(
                "/api/native-sync",
                json=self.wire(id=eid, revision=event["revision"]),
                headers=h,
            )
            self.assertEqual(result.json, {"conflict": True, "current": None})
        for api in (month, "/api/native-sync"):
            self.assertEqual(self.app.test_client().get(api).status_code, 401)
        # An older client omitting category must not publish a still-personal event.
        self.assertEqual(
            owner.put(
                route, json=self.event(visibility="shared"), headers=headers
            ).status_code,
            200,
        )
        updated = next(e for e in owner.get(month).json if e["id"] == eid)
        self.assertEqual(
            (updated["category"], updated["visibility"]), ("personal", "private")
        )
        self.assertEqual(owner.delete(route, headers=headers).status_code, 200)

    def test_converting_shared_to_personal_removes_from_sync_and_external_export(self):
        owner, headers = self.client(3)
        admin, ah = self.client(0)
        event = self.event(title="기존 공유 일정")
        eid = owner.post("/api/events", json=event, headers=headers).json["ids"][0]
        route = f"/api/events/{eid}"
        previous = admin.get("/api/native-sync").json
        self.assertIn(eid, [e["id"] for e in previous["events"]])
        personal = {**event, "category": "personal", "visibility": "shared"}
        self.assertEqual(admin.put(route, json=personal, headers=ah).status_code, 403)
        token = str(uuid.uuid4())
        owner.post(
            "/api/calendar-sync/connection",
            headers=headers,
            json={"connection": token, "label": "테스트"},
        )
        export = (
            "/api/calendar-sync?connection=" + token + "&from=2026-11-01&to=2026-11-30"
        )
        row = next(e for e in owner.get(export).json["events"] if e["id"] == eid)
        attach = {
            "event_id": eid,
            "connection": token,
            "action": "attach",
            "native_hash": "a" * 64,
            "external_key": "n:123456",
            "revision": row["revision"],
        }
        self.assertEqual(
            owner.post(
                "/api/calendar-sync/item", json=attach, headers=headers
            ).status_code,
            200,
        )
        self.assertEqual(
            owner.put(route, json=personal, headers=headers).status_code, 200
        )
        snapshot = admin.get("/api/native-sync?version=" + previous["version"]).json
        self.assertNotIn(eid, [e["id"] for e in snapshot["events"]])
        exported = owner.get(export).json
        self.assertNotIn(eid, [e["id"] for e in exported["events"]])
        self.assertFalse(any(link["event_id"] == eid for link in exported["links"]))
        self.assertEqual(
            owner.post(
                "/api/calendar-sync/item", json=attach, headers=headers
            ).status_code,
            409,
        )
