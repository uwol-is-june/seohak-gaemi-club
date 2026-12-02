"""refresh_fundamentals.py 테스트 — TTM(연간 + YTD − 전년 YTD) · 분기값 차감 · 정정 공시 우선. (TASK-199)
값은 AOS 2026-09-30 실데이터(영업현금흐름 — stockanalysis TTM 612.5M 과 일치)."""
from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import refresh_fundamentals as rf  # noqa: E402

OCF = [
    {"start": "2025-01-01", "end": "2025-09-30", "val": 433_700_000, "form": "10-Q", "filed": "2025-10-28"},
    {"start": "2025-01-01", "end": "2025-09-30", "val": 433_700_000, "form": "10-Q", "filed": "2026-10-29"},
    {"start": "2025-01-01", "end": "2025-12-31", "val": 616_800_000, "form": "10-K", "filed": "2026-02-10"},
    {"start": "2026-01-01", "end": "2026-03-31", "val": 129_400_000, "form": "10-Q", "filed": "2026-04-30"},
    {"start": "2026-01-01", "end": "2026-06-30", "val": 253_800_000, "form": "10-Q", "filed": "2026-07-30"},
    {"start": "2026-01-01", "end": "2026-09-30", "val": 429_400_000, "form": "10-Q", "filed": "2026-10-29"},
    {"start": "2026-01-01", "end": "2026-09-30", "val": 1, "form": "8-K", "filed": "2026-10-29"},  # 정기 공시 아님
]


def test_ttm_fy_plus_ytd_minus_prior():
    t = rf.ttm(rf.clean_entries(OCF, "duration"))
    assert t["value"] == 612_500_000 and t["method"] == "fy+ytd-prior" and t["end"] == "2026-09-30"


def test_ttm_annual_when_latest_is_10k():
    t = rf.ttm(rf.clean_entries([e for e in OCF if e["end"] <= "2025-12-31"], "duration"))
    assert t["value"] == 616_800_000 and t["method"] == "annual"


def test_ttm_none_without_prior_year_pair():
    # 전년 YTD·직전 연간이 없으면 추정하지 않는다
    assert rf.ttm(rf.clean_entries([e for e in OCF if e["start"] == "2026-01-01"], "duration")) is None


def test_quarter_value_by_ytd_difference():
    ents = rf.clean_entries(OCF, "duration")
    assert rf.quarter_value(ents, date(2026, 9, 30)) == 429_400_000 - 253_800_000


def test_clean_entries_keeps_latest_filed():
    ents = rf.clean_entries([
        {"start": "2026-01-01", "end": "2026-03-31", "val": 10, "form": "10-Q", "filed": "2026-04-30"},
        {"start": "2026-01-01", "end": "2026-03-31", "val": 11, "form": "10-Q/A", "filed": "2026-06-01"},
    ], "duration")
    assert [e["val"] for e in ents] == [11]


def test_pick_tag_prefers_latest_period_without_mixing():
    node = {
        "Old": {"units": {"USD": [{"start": "2020-01-01", "end": "2020-12-31", "val": 1, "form": "10-K",
                                   "filed": "2021-02-01"}]}},
        "New": {"units": {"USD": OCF}},
    }
    tag, ents = rf.pick_tag(node, ["Old", "New"], "USD", "duration")
    assert tag == "New" and ents[-1]["end"] == "2026-09-30"
