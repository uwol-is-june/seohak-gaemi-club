"""health_rules.py 테스트 — 규칙 추출·파싱·평가·후보 제안. (TASK-200)"""
from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import health_rules as hr  # noqa: E402

FUND = {
    "asOf": {"end": "2026-09-30", "filed": "2026-10-29", "form": "10-Q"},
    "ttm": {"revenue": 3_803_000_000, "fcf": 561_700_000, "epsDiluted": 3.58},
    "latestQ": {"revenueYoyPct": -0.21, "opMarginPct": 18.4},
    "ratios": {"opMarginTtmPct": 17.49, "roePct": 27.13},
    "balance": {"netDebt": -61_800_000},
}


def test_extract_strips_rule_and_keeps_text():
    assert hr.extract("매출 YoY +8% 이상 [rule: rev_yoy >= 8]") == ("매출 YoY +8% 이상", "rev_yoy >= 8")
    assert hr.extract("PPA 체결") == ("PPA 체결", None)
    try:
        hr.extract("[rule: roe > 1] [rule: roe > 2]")
        raise AssertionError("규칙 두 개는 오류여야 한다")
    except hr.RuleError:
        pass


def test_parse_and_terms():
    assert hr.parse("rev_yoy >= 8 AND op_margin_q > 18") == [("rev_yoy", ">=", 8.0), ("op_margin_q", ">", 18.0)]
    for bad in ("rev_yoy == 8", "growth >= 8", "rev_yoy >= eight"):
        try:
            hr.parse(bad)
            raise AssertionError(bad)
        except hr.RuleError:
            pass


def test_evaluate_met_unmet_pending():
    assert hr.evaluate("op_margin_q >= 18", FUND)["status"] == "met"
    r = hr.evaluate("rev_yoy >= 0", FUND)
    assert r["status"] == "unmet" and r["values"] == {"rev_yoy": -0.21} and r["asOfFiled"] == "2026-10-29"
    assert hr.evaluate("fcf_margin >= 10", FUND)["status"] == "pending"  # 값 없음 = 판정 불가
    assert hr.evaluate("rev_yoy >= 0 and fcf_margin >= 10", FUND)["status"] == "unmet"  # 하나라도 미충족이면 미충족
    assert hr.evaluate("roe > 20", None)["status"] == "pending"


def test_money_metrics_in_billions():
    assert hr.evaluate("fcf_ttm_b >= 0.5", FUND)["status"] == "met"
    assert hr.evaluate("net_debt_b <= 0", FUND)["status"] == "met"


def test_suggest_candidates():
    assert hr.suggest("10-Q 매출 YoY +8% 이상") == "rev_yoy >= 8"
    assert hr.suggest("분기 영업이익률 ≥ 12%") == "op_margin_q >= 12"
    assert hr.suggest("⚑2 분기 GM ≥ 22%(3분기 연속 하락 — 약화)") == "gm_q >= 22"
    assert hr.suggest("GAAP 매출총이익률 71% 이상 · 영업현금/순이익 0.85 이상") == "gm_q >= 71 and ocf_ni >= 0.85"
    assert hr.suggest("순현금 유지(현금 > 총차입)") == "net_debt_b <= 0"
    assert hr.suggest("상근 CFO 선임") is None


def test_suggest_rejects_segment_and_adjusted():
    # 캐시는 연결 GAAP 값뿐 — 세그먼트·조정 지표에 전사 지표를 붙이면 다른 것을 판정한다 (2026-12-02 오탐)
    for cond in ("Q4 북미 온수기 매출 YoY ≥ −3%", "분기 조정 영업이익률 18% 이상", "Gov Ops 매출 YoY 0% 이상",
                 "직전 분기 Cloud 영업이익률 ≥30%", "Mission Systems 마진 14%+", "⚑1 유기 매출 성장 ≥15%"):
        assert hr.suggest(cond) is None, cond


def test_suggest_needs_direction_word():
    # 괄호 속 현재값처럼 방향어가 없는 숫자는 규칙으로 읽지 않는다
    assert hr.suggest("GM 현황 (Q3 74.8%)") is None
