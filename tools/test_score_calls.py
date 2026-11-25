#!/usr/bin/env python3
"""콜 채점 파리티 테스트 — Python 쪽(TASK-60).

공유 픽스처(data/test/call-scoring-fixtures.json)를 score_calls.score_call 에 넣어
기대값과 대조한다. dashboard/lib/calls.fixture.test.ts 가 같은 픽스처를 TS 로 검증하므로,
둘 중 하나라도 규칙이 어긋나면 이 테스트/저 테스트가 깨진다(수기 동기화 drift 방지).

사용법:  python3 tools/test_score_calls.py   (성공 시 exit 0)
"""
from __future__ import annotations

import json
import sys
from datetime import date
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass

sys.path.insert(0, str(Path(__file__).resolve().parent))
import score_calls as sc  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parent.parent
FIXTURES = REPO_ROOT / "data" / "test" / "call-scoring-fixtures.json"


def main() -> int:
    data = json.loads(FIXTURES.read_text(encoding="utf-8"))
    failures = []
    for case in data["cases"]:
        today = date.fromisoformat(case["today"])
        path = [tuple(x) for x in case["path"]] if case.get("path") else None
        result = sc.score_call(case["call"], case["priceNow"], today, path)
        for key, want in case["expect"].items():
            got = result.get(key)
            if got != want:
                failures.append(f"[{case['name']}] {key}: 기대 {want!r} ≠ 실제 {got!r}")

    # 중복 접기 파리티(TASK-139) — 키는 id + call.
    for case in data.get("dedupeCases", []):
        kept = sorted([c["id"], c["call"], c["priceAtCall"]] for c in sc.dedupe_calls(case["calls"]))
        want = sorted(case["expect"])
        if kept != want:
            failures.append(f"[dedupe: {case['name']}] 기대 {want} ≠ 실제 {kept}")

    # 채점 표본 필터 파리티(2026-11-24) — 중복 판단·즉시적중 관망·보유 중 관망 제외.
    for case in data.get("sampleCases", []):
        held_set = {tuple(x) for x in case["held"]}
        scored = [dict(c) for c in case["calls"]]
        sample, _ = sc.scoring_sample(scored, lambda t, d: (t, d) in held_set)
        kept = sorted(s["id"] for s in sample)
        excluded = {s["id"]: s["scoringExcluded"] for s in scored if s.get("scoringExcluded")}
        if kept != sorted(case["expect"]["kept"]) or excluded != case["expect"]["excluded"]:
            failures.append(f"[sample: {case['name']}] 기대 {case['expect']} ≠ 실제 kept={kept} excluded={excluded}")

    # 체결확률 보정 — 호라이즌이 끝난 hold 만 표본(터치만 일찍 확정되는 편향 방지).
    cal = sc.fill_calibration([
        {"call": "hold", "target": {"fillProbability": 80}, "horizonElapsed": True, "directionHit": True},
        {"call": "hold", "target": {"fillProbability": 20}, "horizonElapsed": True, "directionHit": False},
        {"call": "hold", "target": {"fillProbability": 50}, "horizonElapsed": False, "directionHit": True},
        {"call": "hold", "target": {"fillProbability": "unknown"}, "horizonElapsed": True, "directionHit": True},
    ])
    if cal["n"] != 2 or abs(cal["brier"] - 0.04) > 1e-9 or cal["actualPct"] != 50.0:
        failures.append(f"[calibration] 기대 n=2 brier=0.04 actual=50 ≠ 실제 {cal}")

    # 조기 터치 hold — 확정 적중률에서 빼고 진행중(잠정) 관망으로(dashboard benchmark.test.ts 와 같은 입력).
    agg = sc.aggregate([
        {"call": "hold", "status": "적중", "horizonElapsed": False, "directionHit": True,
         "targetErrorPct": None, "excessReturnPct": -14.0, "opportunityCostPct": 0.0},
        {"call": "avoid", "status": "적중", "horizonElapsed": False, "directionHit": True,
         "targetErrorPct": None},
    ])
    want = {"resolvedCount": 1, "earlyTouchHoldCount": 1, "holdResolvedCount": 0, "inProgressHoldCount": 1}
    got = {k: agg[k] for k in want}
    if got != want:
        failures.append(f"[early-touch] 기대 {want} ≠ 실제 {got}")

    total = len(data["cases"]) + len(data.get("dedupeCases", [])) + len(data.get("sampleCases", []))
    if failures:
        print(f"❌ 파리티 실패 ({len(failures)}건):")
        for f in failures:
            print("  - " + f)
        return 1
    print(f"✅ Python 채점 파리티 통과 ({total} 케이스)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
