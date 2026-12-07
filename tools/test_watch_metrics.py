"""watch_metrics.py 테스트 — 트리거 경계값 · 집행된 차수 · 확인(콜) 처리 · firstSeen 승계. (TASK-198)
네트워크 없이 순수 함수만 본다."""
from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import watch_metrics as w  # noqa: E402


def closes(*vals: float, start_day: int = 1) -> list[tuple[str, float]]:
    return [(f"2026-11-{start_day + i:02d}", v) for i, v in enumerate(vals)]


def call(tranches=None, no_chase=None, price=100.0, day="2026-10-01", kind="hold"):
    return {"ticker": "XYZ", "date": day, "call": kind, "skill": "thesis-tracker", "priceAtCall": price,
            "target": {"tranches": tranches, "noChaseAbove": no_chase}}


def triggers(alerts):
    return sorted(a["trigger"] for a in alerts)


# ── 래더 파서 ───────────────────────────────────────────────────────────

def test_next_open_skips_executed_and_attaches_common_condition():
    nt = w.next_open_tranche([
        "1차 ≤$212 (12%) — 체결 2026-10-02 $210.98 × 1주",
        "2차 ≤$200 (44%) — AND 백로그 +20%",
        "3차 ≤$188 (44%) — 조건 없음",
        "AND: ADR 프리미엄 하단",
    ])
    assert nt["label"] == "2차" and nt["price"] == 200
    assert nt["conditions"] == ["백로그 +20%", "ADR 프리미엄 하단"]


def test_next_open_none_when_all_executed_or_empty():
    assert w.next_open_tranche(["1차 ≤$10 — 집행 완료"]) is None
    assert w.next_open_tranche(None) is None


def test_fill_probability_text_is_not_execution():
    assert w.parse_tranche("1차 ≤$100 — 체결확률 18%")["executed"] is False


# ── 가격 트리거 ─────────────────────────────────────────────────────────

def test_move_1d_boundary():
    assert triggers(w.price_alerts("XYZ", closes(100, 107), None)) == ["move-1d"]
    assert triggers(w.price_alerts("XYZ", closes(100, 106.9), None)) == []
    assert triggers(w.price_alerts("XYZ", closes(100, 93), None)) == ["move-1d"]


def test_move_5d_not_duplicated_with_1d():
    # 5거래일 +15%, 당일 +1% → 5d 만
    assert triggers(w.price_alerts("XYZ", closes(100, 103, 106, 109, 113.9, 115), None)) == ["move-5d"]
    # 당일 +10% 가 이미 잡히면 5d 는 내지 않는다
    assert triggers(w.price_alerts("XYZ", closes(100, 100, 100, 100, 100, 110), None)) == ["move-1d"]


def test_ladder_touch_since_is_first_day_in_band():
    c = call(["1차 ≤$90 (30%) — AND 마진 22%+"])
    a = [x for x in w.price_alerts("XYZ", closes(95, 92, 89, 88, 89.5), c) if x["trigger"] == "ladder"][0]
    assert a["since"] == "2026-11-03" and a["severity"] == "high"
    assert "마진 22%+" in a["detail"]


def test_ladder_no_alert_above_price():
    assert "ladder" not in triggers(w.price_alerts("XYZ", closes(95, 91), call(["1차 ≤$90"])))


def test_ladder_already_below_at_call_is_acknowledged_by_that_call():
    # 콜이 차수 아래에서 내려졌으면(priceAtCall ≤ 차수가) 그 콜이 터치를 확인한 것이다 (TSM 사례)
    c = call(["1차 ≤$440 (25%) — 조건 없음"], price=353.1, day="2026-11-06", kind="buy")
    a = [x for x in w.price_alerts("XYZ", closes(380, 378, start_day=20), c) if x["trigger"] == "ladder"][0]
    assert a["since"] == "2026-11-06"
    assert w.acknowledged(a, "2026-11-06")


def test_no_chase_already_above_at_call_is_acknowledged():
    c = call(no_chase=119, price=125, day="2026-10-01")
    a = [x for x in w.price_alerts("XYZ", closes(130, 131), c) if x["trigger"] == "no-chase"][0]
    assert a["since"] == "2026-10-01" and w.acknowledged(a, "2026-10-01")


def test_no_chase():
    a = w.price_alerts("XYZ", closes(100, 118, 121), call(no_chase=119))
    assert "no-chase" in triggers(a)
    assert [x for x in a if x["trigger"] == "no-chase"][0]["since"] == "2026-11-03"


# ── 공시 트리거 ─────────────────────────────────────────────────────────

FILINGS = [
    {"form": "10-Q", "date": "2026-11-05", "items": "", "accession": "A1"},
    {"form": "8-K", "date": "2026-11-04", "items": "2.02,9.01", "accession": "A2"},
    {"form": "8-K", "date": "2026-11-03", "items": "7.01", "accession": "A3"},  # 감시 대상 Item 아님
    {"form": "4", "date": "2026-11-06", "items": "", "accession": "A4"},  # 내부자 거래 — 무시
    {"form": "10-K", "date": "2026-02-01", "items": "", "accession": "A5"},  # lookback 밖
]


def test_filing_alerts_after_last_call_only():
    got = w.filing_alerts("XYZ", FILINGS, "2026-11-01", date(2026, 12, 2))
    assert [(a["trigger"], a["since"]) for a in got] == [("filing", "2026-11-05"), ("8-K", "2026-11-04")]
    assert got[1]["skill"] == "/earnings-team"


def test_filing_on_or_before_call_date_is_ignored():
    assert w.filing_alerts("XYZ", FILINGS, "2026-11-05", date(2026, 12, 2)) == []


def test_recent_filings_shape():
    sub = {"filings": {"recent": {"form": ["10-Q"], "filingDate": ["2026-11-05"], "items": [""],
                                  "accessionNumber": ["0001"]}}}
    assert w.recent_filings(sub) == [{"form": "10-Q", "date": "2026-11-05", "items": "", "accession": "0001"}]


# ── 감시 대상 · 병합 ────────────────────────────────────────────────────

def test_watch_targets_excludes_avoid_only_unless_held():
    calls = [
        {"id": "AAA-20261101-thesis-tracker", "ticker": "AAA", "date": "2026-11-01", "skill": "thesis-tracker", "call": "avoid"},
        {"id": "BBB-20261101-thesis-tracker", "ticker": "BBB", "date": "2026-11-01", "skill": "thesis-tracker", "call": "avoid"},
        {"id": "CCC-20261101-thesis-tracker", "ticker": "CCC", "date": "2026-11-01", "skill": "thesis-tracker", "call": "hold",
         "target": {"tranches": ["1차 ≤$10"]}},
    ]
    t = w.watch_targets(calls, {"BBB", "DDD"}, date(2026, 12, 2))
    assert set(t) == {"BBB", "CCC", "DDD"}
    assert t["CCC"]["call"]["ticker"] == "CCC" and t["CCC"]["lastCallDate"] == "2026-11-01"
    assert t["DDD"]["call"] is None and t["DDD"]["held"]


def test_merge_first_seen_keeps_previous_and_flags_new():
    a1 = w._alert("XYZ", "move-1d", "high", "2026-12-01", "t", "d", "/news-pulse")
    a2 = w._alert("XYZ", "no-chase", "mid", "2026-11-20", "t", "d", "")
    prev = {"alerts": [{**a2, "firstSeen": "2026-11-20T00:00:00+00:00"}]}
    out = w.merge_first_seen([a2, a1], prev, "2026-12-02T00:00:00+00:00")
    assert [a["trigger"] for a in out] == ["move-1d", "no-chase"]  # high 먼저
    assert out[0]["new"] is True and out[1]["new"] is False
    assert out[1]["firstSeen"] == "2026-11-20T00:00:00+00:00"


# ── PER 범위 (TASK-199) ─────────────────────────────────────────────────

FUND = {"currency": "USD", "ttm": {"epsDiluted": 4.0, "operatingIncome": 100, "netIncome": 80},
        "asOf": {"end": "2026-09-30"},
        "peHistory": {"years": 10, "min": 15.0, "p25": 18.0, "median10": 20.0, "p75": 24.0, "max": 30.0}}


def test_pe_band_suppresses_cheap_when_net_income_exceeds_operating():
    # 순이익 > 영업이익(영업 외 이익이 EPS 를 부풀림) → '싸다' 경보 없음, '비싸다'는 유지 (AMZN·GOOGL 사례)
    f = {**FUND, "ttm": {"epsDiluted": 4.0, "operatingIncome": 100, "netIncome": 150}}
    assert w.pe_alerts("XYZ", closes(70, 58), f) == []
    assert w.pe_alerts("XYZ", closes(100, 104), f)[0]["id"].endswith("above-p75")


def test_pe_band_needs_enough_history():
    f = {**FUND, "peHistory": {**FUND["peHistory"], "years": 4}}
    assert w.pe_alerts("XYZ", closes(70, 58), f) == []


def test_pe_band_above_p75_since_streak_start():
    # PER = 종가/4 → 92(23x) · 100(25x) · 104(26x)
    a = w.pe_alerts("XYZ", closes(92, 100, 104), FUND)
    assert len(a) == 1 and a[0]["id"] == "XYZ:pe-band:above-p75" and a[0]["since"] == "2026-11-02"


def test_pe_band_below_min_and_inside():
    assert w.pe_alerts("XYZ", closes(70, 58), FUND)[0]["id"].endswith("below-min")
    assert w.pe_alerts("XYZ", closes(80, 80), FUND) == []


def test_pe_band_skips_non_usd_and_losses():
    assert w.pe_alerts("XYZ", closes(100, 120), {**FUND, "currency": "EUR"}) == []
    assert w.pe_alerts("XYZ", closes(100, 120), {**FUND, "ttm": {"epsDiluted": -1}}) == []
    assert w.pe_alerts("XYZ", closes(100, 120), None) == []


# ── 조건 규칙 판정 (TASK-200) ───────────────────────────────────────────

RFUND = {"asOf": {"end": "2026-09-30", "filed": "2026-10-29", "form": "10-Q"},
         "latestQ": {"revenueYoyPct": -0.21, "opMarginPct": 18.4}, "ratios": {"roePct": 27.1}}


def rcall(checks=None, tranches=None):
    return {"ticker": "XYZ", "date": "2026-10-01", "call": "keep", "healthChecks": checks or [],
            "target": {"tranches": tranches}}


def test_rule_alert_only_when_machine_disagrees():
    live = [rcall([
        {"cond": "매출 YoY 플러스", "status": "met", "rule": "rev_yoy >= 0"},       # 기계 미충족 → high
        {"cond": "영업이익률 18%", "status": "met", "rule": "op_margin_q >= 18"},   # 일치 → 경보 없음
        {"cond": "ROE 30%", "status": "unmet", "rule": "roe >= 25"},               # 기계 충족 → 회복 mid
        {"cond": "FCF 마진", "status": "met", "rule": "fcf_margin >= 10"},          # 값 없음 → 판정 불가 · 경보 없음
        {"cond": "CFO 선임", "status": "pending"},                                 # 규칙 없음 → 무시
    ])]
    alerts, checks = w.rule_alerts("XYZ", live, RFUND)
    assert [(a["severity"], a["title"]) for a in alerts] == [
        ("high", "조건 깨짐: 매출 YoY 플러스"), ("mid", "조건 회복: ROE 30%")]
    assert alerts[0]["since"] == "2026-10-29" and "rev_yoy -0.21" in alerts[0]["detail"]
    assert [c["machine"] for c in checks] == ["unmet", "met", "met", "pending"]


def test_rule_alert_redline_marks_sell_candidate():
    live = [rcall([{"cond": "레드라인 R2 매출 역성장 없음", "status": "met", "rule": "rev_yoy >= 0"}])]
    a = w.rule_alerts("XYZ", live, RFUND)[0][0]
    assert a["title"].startswith("레드라인 조건 깨짐") and "매도 처방 후보" in a["detail"]


def test_rule_alert_tranche_condition_met_and_executed_skipped():
    live = [rcall(tranches=[
        "1차 ≤$212 (12%) — 체결 2026-10-02 $210.98 × 1주 [rule: roe >= 1]",
        "2차 ≤$200 (44%) — AND 영업이익률 18%+ [rule: op_margin_q >= 18]",
        "3차 ≤$188 (44%) — AND 매출 YoY 플러스 [rule: rev_yoy >= 0]",
    ])]
    alerts, checks = w.rule_alerts("XYZ", live, RFUND)
    assert [a["title"] for a in alerts] == ["2차 ≤$200 집행 조건 충족"]
    assert len(checks) == 2  # 집행된 1차는 판정하지 않는다


def test_rule_alert_needs_cache_and_dedupes_across_skills():
    hc = {"cond": "매출 YoY 플러스", "status": "met", "rule": "rev_yoy >= 0"}
    assert w.rule_alerts("XYZ", [rcall([hc])], None) == ([], [])
    alerts, _ = w.rule_alerts("XYZ", [rcall([hc]), rcall([hc])], RFUND)
    assert len(alerts) == 1


# ── 재실행 조건 · 확인 목록 (TASK-198 후속) ──────────────────────────────

def test_stale_when_ledger_or_acks_newer_than_snapshot():
    import json as _json
    import os
    import tempfile
    from pathlib import Path as _P
    orig = (w.ALERTS, w.ACKS, w.LEDGER)
    with tempfile.TemporaryDirectory() as d:
        w.ALERTS, w.ACKS, w.LEDGER = _P(d) / "alerts.json", _P(d) / "acks.json", _P(d) / "calls.jsonl"
        try:
            w.LEDGER.write_text("", encoding="utf-8")
            os.utime(w.LEDGER, (1_000_000_000, 1_000_000_000))  # 2001 — 스냅샷보다 옛날
            w.ALERTS.write_text(_json.dumps({"generatedAt": "2026-12-02T01:00:00+00:00"}), encoding="utf-8")
            assert w.stale(10_000_000) is False
            os.utime(w.LEDGER, None)  # 지금 = 스냅샷 뒤에 콜이 기록됨
            assert w.stale(10_000_000) is True
            w.ACKS.write_text(_json.dumps(["X:move-1d:2026-12-01", 3]), encoding="utf-8")
            assert w.read_acks() == {"X:move-1d:2026-12-01"}
        finally:
            w.ALERTS, w.ACKS, w.LEDGER = orig


def test_news_pulse_report_acknowledges_only_news_pulse_alerts():
    """2026-12-07 POWL — 뉴스펄스는 콜을 남기지 않으므로 보고서 날짜로 처리 여부를 본다."""
    move = {"since": "2026-12-04", "skill": "/news-pulse"}
    filing = {"since": "2026-12-04", "skill": "/earnings-team"}
    assert w.acknowledged(move, "2026-11-18", "2026-12-07")
    assert not w.acknowledged(move, "2026-11-18", "2026-12-02")
    assert not w.acknowledged(filing, "2026-11-18", "2026-12-07")
    assert w.last_news_dates(["POWL"]).get("POWL", "") >= "2026-12-07"
