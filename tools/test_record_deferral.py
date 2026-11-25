"""record_deferral.py 테스트 — 실행 보류 메모의 수명 규칙과 사유 칸 표시."""
from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import record_deferral as d  # noqa: E402
import render_track_record as r  # noqa: E402

TODAY = date(2026, 11, 16)

POWL = {"ticker": "POWL", "skill": "earnings-team", "runAfter": "2026-11-17",
        "why": "FY26 Q4 실적 11/16 장후 발표", "plan": "", "date": "2026-11-10",
        "recordedAt": "2026-11-10T07:46:00+00:00"}
OLD_CALL = {"ticker": "POWL", "recordedAt": "2026-10-07T01:00:00+00:00"}
NEW_CALL = {"ticker": "POWL", "recordedAt": "2026-11-17T09:00:00+00:00"}


def test_active_before_run_after():
    act = d.active_deferrals([POWL], [OLD_CALL], TODAY)
    assert act["POWL"]["due"] is False
    assert "⏳" in d.badge(act["POWL"]) and "/earnings-team" in d.badge(act["POWL"])


def test_due_on_run_after():
    act = d.active_deferrals([POWL], [OLD_CALL], date(2026, 11, 17))
    assert act["POWL"]["due"] is True
    assert "⏰" in d.badge(act["POWL"])


def test_new_call_resolves():
    assert d.active_deferrals([POWL], [OLD_CALL, NEW_CALL], TODAY) == {}


def test_cancel_resolves_and_last_line_wins():
    cancel = {"ticker": "POWL", "cancel": True, "recordedAt": "2026-11-12T00:00:00+00:00"}
    assert d.active_deferrals([POWL, cancel], [], TODAY) == {}
    again = {**POWL, "runAfter": "2026-11-20", "recordedAt": "2026-11-13T00:00:00+00:00"}
    assert d.active_deferrals([POWL, cancel, again], [], TODAY)["POWL"]["runAfter"] == "2026-11-20"


def test_badge_escapes_pipe():
    assert "\\|" in d.badge({**POWL, "why": "a | b", "due": False})


def test_reason_cell_prefixes_deferral_untruncated():
    long_why = "가" * 150
    cell = r._reason({"reason": "옛 사유"}, defer={**POWL, "why": long_why, "due": False})
    assert cell.startswith("⏳") and long_why in cell and cell.endswith("<br>옛 사유")
    assert r._reason({"reason": "옛 사유"}) == "옛 사유"


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_"):
            fn()
    print("ok")
