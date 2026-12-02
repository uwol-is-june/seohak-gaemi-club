#!/usr/bin/env python3
"""record_call.py 기록 검증 테스트 (TASK-156) — build_call · 게이트 1~4 · 입력 검증.

네트워크를 쓰지 않도록 모든 케이스에 --price 를 준다. 원장 파일은 건드리지 않는다
(append_call 은 부르지 않고, id 충돌 케이스만 임시 원장으로 돌린다).

실행:  python3 tools/run_tests.py   (pytest 가 있으면 `pytest tools` 도 된다)
"""
from __future__ import annotations

import contextlib
import io
import json
import shlex
import sys
import tempfile
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import record_call as rc  # noqa: E402


def build(cmd: str) -> tuple[dict | None, str, str | None]:
    """(row, 경고 출력, 에러 메시지). 게이트가 막으면 row=None · 에러 메시지."""
    args = rc.build_parser().parse_args(shlex.split(cmd))
    out = io.StringIO()
    try:
        with contextlib.redirect_stdout(out):
            row = rc.build_call(args)
    except SystemExit as e:
        return None, out.getvalue(), str(e.code)
    return row, out.getvalue(), None


BASE = "--ticker XYZ --skill thesis-tracker --price 100 --health 7"


def test_buy_minimal():
    row, _, err = build(f"{BASE} --call buy")
    assert err is None
    assert row["call"] == "buy" and row["priceAtCall"] == 100 and row["health"] == 7
    assert row["id"] == f"XYZ-{date.today().strftime('%Y%m%d')}-thesis-tracker"
    assert "target" not in row


def test_gate1_hold_band_requires_fill_probability():
    _, _, err = build(f"{BASE} --call hold --tier T2 --required-mos 25 --target-low 70 --target-high 80")
    assert err and "--fill-probability" in err


def test_gate2_low_fill_requires_plan():
    cmd = f"{BASE} --call hold --tier T2 --required-mos 25 --target-low 70 --target-high 80 --horizon-months 24"
    _, _, err = build(cmd + " --fill-probability 10")
    assert err and "--low-fill-plan" in err
    _, _, err = build(cmd + " --fill-probability unknown")
    assert err and "--low-fill-plan" in err
    row, _, err = build(cmd + " --fill-probability 10 --low-fill-plan catalyst-wait")
    assert err is None and row["target"]["lowFillPlan"] == "catalyst-wait"


def test_gate3_market_timing_warns():
    row, out, err = build(
        f"{BASE} --call hold --tier T2 --required-mos 25 --target-low 60 --target-high 75 "
        "--horizon-months 6 --fill-probability 30"
    )
    assert err is None and row is not None
    assert "마켓타이밍" in out


def test_gate4_high_vs_first_tranche_hold_only():
    ladder = '--tranche "1차 ≤$85 (30%)" "2차 ≤$75 (70%)"'
    _, out, _ = build(
        f"{BASE} --call hold --tier T2 --required-mos 25 --target-low 75 --target-high 80 "
        f"--horizon-months 24 --fill-probability 40 {ladder}"
    )
    assert "1차 차수 가격" in out
    # keep 의 target 은 도달 목표가 — 증액 래더와 달라도 경고하지 않는다.
    _, out, _ = build(f"{BASE} --call keep --target-low 120 --target-high 140 {ladder}")
    assert "1차 차수 가격" not in out


def test_ladder_only_keep_is_not_dropped():
    # target-low/high 없이 래더·추격금지선만 넘겨도 원장에 들어가야 한다(TASK-142).
    row, _, err = build(f'{BASE} --call keep --tranche "1차 ≤$90 (50%)" "AND: 가이던스 유지" --no-chase 120')
    assert err is None
    assert row["target"] == {"tranches": ["1차 ≤$90 (50%)", "AND: 가이던스 유지"], "noChaseAbove": 120.0}


def test_fair_value_recorded_and_validated():
    # 관망의 low/high 는 진입 밴드라 목표가(내재가치)는 별도 필드로만 전달된다(TASK-164).
    row, _, err = build(f"{BASE} --call hold --tier T2 --required-mos 25 --target-low 70 --target-high 80 "
                        "--horizon-months 24 --fill-probability 40 --fair-value 120")
    assert err is None and row["target"]["fairValue"] == 120.0
    row, _, err = build(f"{BASE} --call avoid --fair-value 90")
    assert err is None and row["target"] == {"fairValue": 90.0, "horizonMonths": 12}  # avoid 기본 12M
    _, _, err = build(f"{BASE} --call avoid --fair-value 0")
    assert err and "--fair-value" in err


def test_tranche_format_rejected():
    _, _, err = build(f'{BASE} --call keep --tranche "잔여는 조정 시 분할"')
    assert err and "래더로 읽을 수 없습니다" in err


def test_date_validation():
    _, _, err = build(f"{BASE} --call buy --date 2026-13-01")
    assert err and "YYYY-MM-DD" in err
    future = (date.today() + timedelta(days=3)).isoformat()
    _, _, err = build(f"{BASE} --call buy --date {future}")
    assert err and "미래" in err
    past = (date.today() - timedelta(days=3)).isoformat()
    # 과거 날짜 + --price 는 허용
    row, _, err = build(f"{BASE} --call buy --date {past}")
    assert err is None and row["date"] == past
    # 과거 날짜 + --price 없음은 거부(오늘 시세가 과거 시점가로 박제되는 것 방지)
    args = rc.build_parser().parse_args(
        shlex.split(f"--ticker XYZ --skill s --call avoid --date {past}"))
    try:
        rc.build_call(args)
        raise AssertionError("과거 날짜 + --price 없음이 통과했다")
    except SystemExit as e:
        assert "--price" in str(e.code)


def test_band_and_mos_validation():
    _, _, err = build(f"{BASE} --call hold --target-low 90 --target-high 80 --fill-probability 50")
    assert err and "보다 큽니다" in err
    _, out, err = build(f"{BASE} --call hold --tier T1 --required-mos 30 --target-low 70 --target-high 80 "
                        "--fill-probability 50")
    assert err is None and "요구 MOS 범위" in out
    _, _, err = build(f"{BASE} --call buy --required-mos 150")
    assert err and "0~100" in err


def test_health_warning():
    _, out, _ = build("--ticker XYZ --skill thesis-tracker --price 100 --call keep")
    assert "--health 가 없습니다" in out
    _, out, _ = build("--ticker XYZ --skill quality-screen --price 100 --call avoid")
    assert "--health" not in out


def test_health_checks_recorded_and_normalized():
    # 건강도 근거(TASK-167) — 한글·영문·기호 상태어가 met/unmet/pending 으로 박제된다.
    row, out, err = build(
        f'{BASE} --call keep --health-check "PPA 추가 체결 | 충족" "FERC 규칙 | 미정" '
        '--health-check "FCF 마진 10%+ | ❌"'
    )
    assert err is None and "근거(--health-check)가 없습니다" not in out
    assert row["healthChecks"] == [
        {"cond": "PPA 추가 체결", "status": "met"},
        {"cond": "FERC 규칙", "status": "pending"},
        {"cond": "FCF 마진 10%+", "status": "unmet"},
    ]
    # 조건 문자열 안의 '|'는 살리고 마지막 '|' 뒤만 상태로 읽는다.
    row, _, _ = build(f'{BASE} --call keep --health-check "A|B 둘 중 하나 | met"')
    assert row["healthChecks"] == [{"cond": "A|B 둘 중 하나", "status": "met"}]


def test_health_check_rule_extracted_and_validated():
    # TASK-200 — [rule: ...] 는 cond 에서 빠져 rule 필드로 박제된다.
    row, _, err = build(f'{BASE} --call keep --health-check "분기 매출 YoY +8% 이상 [rule: rev_yoy >= 8] | 충족"')
    assert err is None
    assert row["healthChecks"] == [{"cond": "분기 매출 YoY +8% 이상", "status": "met", "rule": "rev_yoy >= 8"}]
    # 모르는 지표·틀린 형식은 기록 단계에서 막는다(영원히 '판정 불가'로 남지 않게)
    _, _, err = build(f'{BASE} --call keep --health-check "X [rule: revenue_growth >= 8] | 충족"')
    assert err and "모르는 지표" in err
    _, _, err = build(f'{BASE} --call keep --health-check "X [rule: rev_yoy = 8] | 충족"')
    assert err and "규칙 형식 오류" in err


def test_tranche_rule_validated_and_kept_raw():
    row, _, err = build(f'{BASE} --call keep --tranche "2차 ≤$90 (40%) — AND 매출 YoY +5% [rule: rev_yoy >= 5]"')
    assert err is None and row["target"]["tranches"] == ["2차 ≤$90 (40%) — AND 매출 YoY +5% [rule: rev_yoy >= 5]"]
    _, _, err = build(f'{BASE} --call keep --tranche "2차 ≤$90 — AND x [rule: nope > 1]"')
    assert err and "--tranche" in err


def test_health_checks_format_and_warning():
    _, _, err = build(f'{BASE} --call keep --health-check "상태 없는 조건"')
    assert err and "--health-check" in err
    _, _, err = build(f'{BASE} --call keep --health-check "조건 | 아마도"')
    assert err and "--health-check" in err
    row, out, _ = build(f"{BASE} --call keep")
    assert "healthChecks" not in row and "근거(--health-check)가 없습니다" in out


def test_append_suffixes_id_when_call_differs():
    # 같은 날·같은 스킬 hold 뒤 buy → id 에 -buy 를 붙여 hold 를 보존한다(TASK-139).
    orig = rc.LEDGER
    with tempfile.TemporaryDirectory() as d:
        rc.LEDGER = Path(d) / "calls.jsonl"
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                rc.append_call({"id": "A-1-t", "call": "hold"})
                rc.append_call({"id": "A-1-t", "call": "buy"})
            ids = [json.loads(l)["id"] for l in rc.LEDGER.read_text(encoding="utf-8").splitlines()]
        finally:
            rc.LEDGER = orig
    assert ids == ["A-1-t", "A-1-t-buy"]




# ── 2026-10-02 보정 (TASK-175·177) ──────────────────────────────────────────────

def test_mos_ranges_recalibrated():
    assert rc.TIER_MOS_RANGE == {"T1": (0.0, 10.0), "T2": (10.0, 20.0), "T3": (30.0, 40.0)}
    _, out, _ = build(f"{BASE} --call keep --tier T2 --required-mos 25")
    assert "요구 MOS 범위는 10~20%" in out
    _, out, _ = build(f"{BASE} --call keep --tier T2 --required-mos 15")
    assert "요구 MOS 범위" not in out


def test_gate5_external_fair_value_recorded_and_checked():
    row, out, err = build(f"{BASE} --call keep --fair-value 300 --ext-fair-value 433 --ext-source morningstar")
    assert err is None
    assert row["target"]["extFairValue"] == 433 and row["target"]["extSource"] == "morningstar"
    assert "보수 이탈" in out  # 300/433 = 69%
    _, out, _ = build(f"{BASE} --call keep --fair-value 400 --ext-fair-value 433 --ext-source morningstar")
    assert "이탈" not in out
    _, out, _ = build(f"{BASE} --call keep --fair-value 600 --ext-fair-value 433 --ext-source morningstar")
    assert "낙관 이탈" in out


def test_gate5_explained_gap_is_recorded_and_silences_warning():
    row, out, err = build(f'{BASE} --call keep --fair-value 600 --ext-fair-value 433 --ext-source morningstar '
                          f'--ext-gap-explained "02-report-explained"')
    assert err is None
    assert row["target"]["extGapNote"] == "02-report-explained"
    assert "낙관 이탈.\n" not in out and "해명 기록됨" in out
    _, _, err = build(f'{BASE} --call keep --fair-value 600 --ext-gap-explained "x"')
    assert err and "--ext-fair-value" in err


def test_gate5_requires_source_and_warns_when_missing():
    _, _, err = build(f"{BASE} --call keep --fair-value 300 --ext-fair-value 433")
    assert err and "--ext-source" in err
    _, out, _ = build(f"{BASE} --call keep --fair-value 300")
    assert "외부 교차점검" in out
    _, out, _ = build(f"{BASE} --call avoid --fair-value 300")
    assert "외부 교차점검" not in out


# ── 게이트 6~9 (2026-11-24) ─────────────────────────────────────────────────

HOLD = f"{BASE} --call hold --tier T2 --required-mos 15 --horizon-months 24 --fill-probability 40"


def test_gate6_hold_band_at_or_above_price_is_rejected():
    _, _, err = build(f"{HOLD} --target-low 90 --target-high 100")
    assert err and "기록 즉시 '적중'" in err
    _, _, err = build(f"{HOLD} --target-low 90 --target-high 120")
    assert err and "buy" in err
    row, _, err = build(f"{HOLD} --target-low 80 --target-high 95")
    assert err is None and row["target"]["high"] == 95


def test_gate7_hold_on_held_ticker_is_rejected():
    saved = rc.TRADES
    with tempfile.TemporaryDirectory() as d:
        p = Path(d) / "trades.jsonl"
        p.write_text(json.dumps({"date": "2026-01-02", "filledAt": "2026-01-02T10:00:00+09:00",
                                 "ticker": "XYZ", "side": "buy", "qty": 2.0, "price": 90.0}) + "\n",
                     encoding="utf-8")
        rc.TRADES = p
        try:
            _, _, err = build(f"{HOLD} --target-low 80 --target-high 95")
            assert err and "keep" in err
            row, _, err = build(f"{HOLD} --target-low 80 --target-high 95 --not-held")
            assert err is None and row["call"] == "hold"
            row, _, err = build(f"{BASE} --call keep")  # keep 은 그대로 통과
            assert err is None
            # 전량 매도 후엔 다시 관망 가능
            with p.open("a", encoding="utf-8") as f:
                f.write(json.dumps({"date": "2026-02-02", "filledAt": "2026-02-02T10:00:00+09:00",
                                    "ticker": "XYZ", "side": "sell", "qty": 2.0, "price": 99.0}) + "\n")
            row, _, err = build(f"{HOLD} --target-low 80 --target-high 95")
            assert err is None
        finally:
            rc.TRADES = saved


def test_redline_text_classification():
    fired = lambda c, s="pending": rc.redline_fired({"cond": c, "status": s})
    assert fired("정성 RL Huang 이탈 발동")                       # NVDA 11-18 — 문구가 발동
    assert fired("레드라인 미발동 (#2 후단 발동)", "unmet")          # ADBE — 상태가 미충족
    assert not fired("레드라인 0/7 발동", "met")                    # SAP — 0건
    assert not fired("레드라인 0 발동 (#5 감시)", "met")            # AMZN
    assert not fired("레드라인 0건 발동", "met")
    assert not fired("정성 RL: Huang 예정 외 이탈 없음")            # 감시 문구
    assert not fired("ARR 성장 둔화 발동", "unmet")                  # 레드라인 조건이 아님


def test_gate8_fired_redline_must_be_unmet():
    _, _, err = build(f'{BASE} --call keep --health 2 --health-check "정성 RL Huang 이탈 발동 | 미정"')
    assert err and "미충족" in err
    row, _, err = build(f'{BASE} --call keep --health 2 --health-check "정성 RL Huang 이탈 발동 | 미충족"')
    assert err is None and row["healthChecks"][0]["status"] == "unmet"


def test_gate9_fired_redline_caps_health():
    _, _, err = build(f'{BASE} --call keep --health 4 --health-check "레드라인 R6 발동 | 미충족"')
    assert err and "상한" in err
    row, _, err = build(f'{BASE} --call keep --health 4 --health-check "레드라인 0/7 미발동 | 충족"')
    assert err is None


def test_avoid_gets_default_12m_horizon():
    row, _, err = build(f"{BASE} --call avoid")
    assert err is None and row["target"]["horizonMonths"] == 12
    row, _, err = build(f"{BASE} --call avoid --horizon-months 6")
    assert err is None and row["target"]["horizonMonths"] == 6


if __name__ == "__main__":
    import run_tests
    raise SystemExit(run_tests.run_module(sys.modules[__name__]))
