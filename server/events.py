"""Calendar dates, event storage, and the web calendar API."""

import calendar
from datetime import date, timedelta
import re

from flask import Blueprint, abort, jsonify, request, session
from korean_lunar_calendar import KoreanLunarCalendar

from calendar_holidays import holidays_for_year
from .auth import required, user
from .database import db, next_event_id


events_bp = Blueprint("events", __name__)

EVENT_COLORS = [
    {"id": "sage", "label": "숲초록", "hex": "#36705b"},
    {"id": "blue", "label": "파랑", "hex": "#3568a1"},
    {"id": "rose", "label": "진분홍", "hex": "#a74d6d"},
    {"id": "amber", "label": "황토", "hex": "#9d5c1d"},
    {"id": "violet", "label": "보라", "hex": "#7454a1"},
    {"id": "red", "label": "빨강", "hex": "#b52e32"},
    {"id": "coral", "label": "산호", "hex": "#b9473a"},
    {"id": "orange", "label": "주황", "hex": "#b84b00"},
    {"id": "gold", "label": "금빛", "hex": "#876500"},
    {"id": "lime", "label": "올리브", "hex": "#4f7200"},
    {"id": "teal", "label": "청록", "hex": "#007a70"},
    {"id": "cyan", "label": "하늘", "hex": "#007594"},
    {"id": "indigo", "label": "남보라", "hex": "#5146b8"},
    {"id": "magenta", "label": "자홍", "hex": "#ac287a"},
    {"id": "brown", "label": "갈색", "hex": "#84532b"},
    {"id": "slate", "label": "회색", "hex": "#52616b"},
]


def lunar_to_solar(year, month, day, leap=False):
    lunar = KoreanLunarCalendar()
    if not lunar.setLunarDate(year, month, day, leap) or bool(
        lunar.isIntercalation
    ) != bool(leap):
        return None
    return lunar.SolarIsoFormat()


def occurrences(event, year):
    source_year, month, day = map(int, event["day"].split("-"))
    if not event["annual"]:
        years = [source_year]
    elif event["calendar_type"] == "lunar":
        years = [year - 1, year, year + 1]
    else:
        years = [year]
    for occurrence_year in years:
        if event["calendar_type"] == "lunar":
            stamp = lunar_to_solar(occurrence_year, month, day, event["leap"])
            if stamp:
                yield stamp
        else:
            try:
                yield date(occurrence_year, month, day).isoformat()
            except ValueError:
                pass


def requested_month():
    month = request.args.get("month", "")
    if not re.fullmatch(r"(19|20)\d{2}-(0[1-9]|1[0-2])", month):
        abort(400)
    return month


@events_bp.get("/api/holidays")
@required
def holiday_month():
    month = requested_month()
    dates = holidays_for_year(int(month[:4]))
    return jsonify(
        {day: reason for day, reason in dates.items() if day.startswith(month)}
    )


@events_bp.get("/api/lunar-picker-month")
@required
def lunar_picker_month():
    stamp = requested_month()
    year, month = map(int, stamp.split("-"))
    leap = request.args.get("leap") == "1"
    first = lunar_to_solar(year, month, 1, leap)
    length = 0
    if first:
        # The final supported lunar month can be shorter than 29 days.
        low, high = 1, 30
        while low < high:
            middle = (low + high + 1) // 2
            if lunar_to_solar(year, month, middle, leap):
                low = middle
            else:
                high = middle - 1
        length = low
    return jsonify(first=first, days=length)


@events_bp.get("/api/lunar")
@required
def lunar_month():
    year, month = map(int, requested_month().split("-"))
    result = {}
    for day in range(1, calendar.monthrange(year, month)[1] + 1):
        lunar = KoreanLunarCalendar()
        if lunar.setSolarDate(year, month, day):
            result[date(year, month, day).isoformat()] = {
                "month": lunar.lunarMonth,
                "day": lunar.lunarDay,
                "leap": bool(lunar.isIntercalation),
            }
    return jsonify(result)


def calendar_date(stamp, kind, leap=False):
    if not isinstance(stamp, str) or not re.fullmatch(
        r"(19|20)\d{2}-\d{2}-\d{2}", stamp
    ):
        raise ValueError("날짜는 YYYY-MM-DD 형식으로 입력해 주세요.")
    if kind == "lunar":
        converted = lunar_to_solar(*map(int, stamp.split("-")), leap)
        if not converted:
            raise ValueError(
                "유효하지 않은 음력 날짜입니다. 윤달 여부와 지원 범위를 확인해 주세요."
            )
        return date.fromisoformat(converted)
    return date.fromisoformat(stamp)


def event_spans(event, year):
    start_source = event["day"]
    end_source = event["end_day"] or start_source
    start_year = int(start_source[:4])
    year_offset = int(end_source[:4]) - start_year
    years = [year - 1, year, year + 1] if event["annual"] else [start_year]
    for y in years:
        start = f"{y:04d}" + start_source[4:]
        end = f"{y + year_offset:04d}" + end_source[4:]
        try:
            start_date = calendar_date(start, event["calendar_type"], event["leap"])
            end_date = calendar_date(end, event["calendar_type"], event["leap"])
            if 0 <= (end_date - start_date).days <= 365:
                yield start_date.isoformat(), end_date.isoformat()
        except ValueError:
            continue


def calendar_segments(event, start, end):
    # Widgets use day/end_day directly. Give every client the same visible weekdays.
    if event["category"] != "work" or start == end:
        yield {"day": start, "end_day": end}
        return

    current = date.fromisoformat(start)
    last = date.fromisoformat(end)
    if current.weekday() >= 5:
        current += timedelta(days=7 - current.weekday())

    spans = []
    elapsed = 0
    while current <= last:
        friday = current + timedelta(days=4 - current.weekday())
        through = min(friday, last)
        spans.append((current, through, elapsed))
        elapsed += (through - current).days + 1
        current = friday + timedelta(days=3)
    for first, through, offset in spans:
        yield {
            "day": first.isoformat(),
            "end_day": through.isoformat(),
            "occurrence_start": start,
            "occurrence_end": end,
            "work_day_offset": offset,
            "work_day_total": elapsed,
        }


@events_bp.get("/api/events")
@required
def events():
    year, month = map(int, requested_month().split("-"))
    first = date(year, month, 1).isoformat()
    last = date(year, month, calendar.monthrange(year, month)[1]).isoformat()
    with db() as connection:
        rows = connection.execute(
            "SELECT e.*,u.name AS author FROM events e JOIN users u ON e.owner=u.id WHERE e.visibility='shared' OR e.owner=?",
            (session["uid"],),
        ).fetchall()
    result = []
    for row in rows:
        event = dict(row)
        for start, end in event_spans(event, year):
            if start > last or end < first:
                continue
            for segment in calendar_segments(event, start, end):
                if segment["day"] <= last and segment["end_day"] >= first:
                    result.append(
                        {
                            **event,
                            "source_day": event["day"],
                            "source_end_day": event["end_day"],
                            **segment,
                        }
                    )
    return jsonify(
        sorted(result, key=lambda event: (event["day"], event["clock"], event["id"]))
    )


@events_bp.route("/api/events", methods=["POST"])
@events_bp.route("/api/events/<int:eid>", methods=["PUT", "DELETE"])
@required
def save(eid=None):
    with db() as connection:
        connection.execute("BEGIN IMMEDIATE")
        return write_event(
            connection,
            eid,
            {} if request.method == "DELETE" else request.get_json() or {},
            request.method,
        )


def write_event(connection, eid, payload, method):
    if eid is not None:
        old = connection.execute(
            "SELECT * FROM events WHERE id=? AND (visibility='shared' OR owner=?)",
            (eid, session["uid"]),
        ).fetchone()
        if not old:
            abort(404)
        if old["owner"] != session["uid"] and not user()["admin"]:
            abort(403)
        if old["sync_readonly"]:
            return jsonify(
                error="휴대전화의 반복 일정입니다. 원본 캘린더에서 수정·삭제해 주세요."
            ), 409
    if method == "DELETE":
        connection.execute("DELETE FROM events WHERE id=?", (eid,))
        return jsonify(ok=True)
    title = str(payload.get("title", "")).strip()
    day = str(payload.get("day", ""))
    clock = str(payload.get("clock", ""))
    note = str(payload.get("note", ""))
    kind = payload.get("calendar_type", "solar")
    annual = payload.get("annual", False)
    leap = payload.get("leap", False)
    if (
        kind not in ("solar", "lunar")
        or type(annual) is not bool
        or type(leap) is not bool
    ):
        abort(400)
    end_day = payload.get("end_day") or day
    visibility = payload.get("visibility", "shared")
    color = payload.get("color", "sage")
    if visibility not in ("shared", "private") or color not in {
        entry["id"] for entry in EVENT_COLORS
    }:
        abort(400)
    if eid and (old["calendar_type"] != kind or bool(old["annual"]) != annual):
        if connection.execute(
            "SELECT 1 FROM calendar_links WHERE event_id=?", (eid,)
        ).fetchone():
            return jsonify(
                error="연동 중인 일정의 날짜 기준·반복 설정은 변경할 수 없습니다. 새 일정으로 등록해 주세요."
            ), 409
    if kind == "solar":
        leap = False
    try:
        start_date = calendar_date(day, kind, leap)
        end_date = calendar_date(end_day, kind, leap)
    except (ValueError, TypeError):
        return jsonify(
            error="날짜가 유효하지 않습니다. 음력은 윤달 여부도 확인해 주세요."
        ), 400
    if not 0 <= (end_date - start_date).days <= 365:
        return jsonify(
            error="종료일은 시작일 이후여야 하며 일정 기간은 최대 366일입니다."
        ), 400
    entries = payload.get("entries", [{"title": title, "clock": clock}])
    if "entries" in payload and eid is not None:
        abort(400)
    if not isinstance(entries, list) or not 1 <= len(entries) <= 50 or len(note) > 2000:
        abort(400)
    titles_and_times = []
    for entry in entries:
        if not isinstance(entry, dict):
            abort(400)
        name, start_time = entry.get("title"), entry.get("clock", "")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 100:
            abort(400)
        if not isinstance(start_time, str) or (
            start_time and not re.fullmatch(r"([01]\d|2[0-3]):[0-5]\d", start_time)
        ):
            abort(400)
        titles_and_times.append((name.strip(), start_time))
    category = payload.get("category", old["category"] if eid is not None else "family")
    if category not in ("family", "work", "personal"):
        abort(400)
    if category == "personal":
        if eid and old["owner"] != session["uid"]:
            abort(403)
        visibility = "private"
    ids = []
    for title, clock in titles_and_times:
        values = (
            title,
            day,
            clock,
            note,
            kind,
            int(annual),
            int(leap),
            end_day,
            visibility,
            color,
            category,
        )
        target_id = eid or next_event_id(connection)
        ids.append(target_id)
        if eid:
            connection.execute(
                "UPDATE events SET title=?,day=?,clock=?,note=?,calendar_type=?,annual=?,leap=?,end_day=?,visibility=?,color=?,category=? WHERE id=?",
                values + (eid,),
            )
        else:
            connection.execute(
                "INSERT INTO events(id,title,day,clock,note,calendar_type,annual,leap,end_day,visibility,color,category,owner) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (target_id,) + values + (session["uid"],),
            )
    return jsonify(ok=True, ids=ids)
