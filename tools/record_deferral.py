#!/usr/bin/env python3
"""실행 보류 메모 — 스킬을 '지금 말고 나중에' 돌리기로 했을 때 그 이유와 시점을 남긴다.

왜 필요한가:
    2026-11-10 `/investment-team POWL` 을 실적 발표 6일 전이라 미뤘다. 그런데 판단 기록부에는
    새 콜이 생기지 않으니 '판단 사유' 칸에는 10-07 사유만 남았다. 엿새 뒤 "POWL 왜 안 돌렸지?"를
    지난 대화 기록을 뒤져서야 답할 수 있었다. 미룬 이유는 판단이 아니라 **일정**이라
    판단 기록부(data/calls.jsonl · 채점 대상)에 넣으면 안 된다. 그래서 따로 둔다.

저장소: data/deferrals.jsonl (append-only). 한 줄 = 메모 하나.
    {"ticker", "skill", "runAfter", "why", "plan", "date", "recordedAt"}  — 해제는 {"ticker", "cancel": true, ...}

살아있는 메모(대시보드 lib/deferrals.ts 와 같은 규칙):
    종목별 **마지막 줄**만 본다. 그 줄이 해제(cancel)이거나, 그 뒤에 그 종목의 콜이
    판단 기록부에 기록됐으면(recordedAt 이 더 늦으면) 끝난 메모다 — 미뤘던 실행을 했다는 뜻이다.
    runAfter 가 오늘 이하면 '실행 시점 도래'로 표시한다.

실행:
    python3 tools/record_deferral.py --ticker POWL --skill earnings-team --run-after 2026-11-17 \\
        --why "FY26 Q4 실적 11/16 장 마감 후 발표 — 지금 돌리면 FY25 데이터로 분석" \\
        --plan "fetch_financials.py POWL --cross → /earnings-team POWL, 논제 흔들리면 /investment-team"
    python3 tools/record_deferral.py --cancel POWL --why "사용자 취소"
    python3 tools/record_deferral.py --list
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import date, datetime, timezone
from pathlib import Path

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFERRALS = REPO_ROOT / "data" / "deferrals.jsonl"
CALLS = REPO_ROOT / "data" / "calls.jsonl"

_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def load_deferrals(path: Path = DEFERRALS) -> list[dict]:
    if not path.exists():
        return []
    out = []
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line:
            continue
        try:
            obj = json.loads(line)
        except json.JSONDecodeError:
            continue  # 깨진 줄은 건너뛴다
        if isinstance(obj, dict) and isinstance(obj.get("ticker"), str):
            out.append(obj)
    return out


def active_deferrals(deferrals: list[dict], calls: list[dict], today: date) -> dict[str, dict]:
    """종목 → 살아있는 메모(+ 'due': 실행 시점 도래 여부)."""
    last: dict[str, dict] = {}
    for d in sorted(deferrals, key=lambda d: str(d.get("recordedAt") or "")):
        last[d["ticker"].upper()] = d
    latest_call: dict[str, str] = {}
    for c in calls:
        t = str(c.get("ticker") or "").upper()
        ra = str(c.get("recordedAt") or "")
        if ra > latest_call.get(t, ""):
            latest_call[t] = ra
    out = {}
    for t, d in last.items():
        if d.get("cancel"):
            continue
        if latest_call.get(t, "") > str(d.get("recordedAt") or ""):
            continue  # 미룬 뒤 콜이 기록됨 = 실행 완료
        run_after = str(d.get("runAfter") or "")
        out[t] = {**d, "due": bool(_DATE.match(run_after)) and run_after <= today.isoformat()}
    return out


def badge(d: dict) -> str:
    """판단 사유 칸 앞에 붙는 한 줄. 표 셀이므로 '|' 는 이스케이프한다."""
    ra = d.get("runAfter") or "?"
    head = f"⏰ **실행 시점 도래**({ra}~)" if d.get("due") else f"⏳ **실행 보류** → {ra}부터"
    skill = d.get("skill")
    s = f"{head} `/{skill}`" if skill else head
    why = str(d.get("why") or "").strip()
    if why:
        s += f" — {why}"
    return s.replace("|", "\\|")


def _load_calls() -> list[dict]:
    if not CALLS.exists():
        return []
    out = []
    for line in CALLS.read_text(encoding="utf-8").splitlines():
        try:
            out.append(json.loads(line))
        except json.JSONDecodeError:
            pass
    return out


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="스킬 실행 보류 메모를 data/deferrals.jsonl 에 기록한다")
    ap.add_argument("--ticker")
    ap.add_argument("--skill", help="나중에 돌릴 스킬 (예: earnings-team)")
    ap.add_argument("--run-after", help="이 날짜부터 실행 (YYYY-MM-DD)")
    ap.add_argument("--why", help="왜 지금이 아닌가 (기다리는 이벤트·날짜)")
    ap.add_argument("--plan", help="그때 할 일 (명령 순서)")
    ap.add_argument("--cancel", metavar="TICKER", help="해당 종목의 보류 메모를 해제")
    ap.add_argument("--list", action="store_true", help="살아있는 메모 출력")
    args = ap.parse_args(argv)

    if args.list:
        act = active_deferrals(load_deferrals(), _load_calls(), date.today())
        if not act:
            print("살아있는 실행 보류 메모 없음")
        for t, d in sorted(act.items(), key=lambda kv: str(kv[1].get("runAfter"))):
            print(f"{t:6} {badge(d)}" + (f"\n       그때: {d['plan']}" if d.get("plan") else ""))
        return 0

    now = datetime.now(timezone.utc).isoformat()
    if args.cancel:
        row = {"ticker": args.cancel.upper(), "cancel": True, "why": args.why or "",
               "date": date.today().isoformat(), "recordedAt": now}
    else:
        missing = [n for n in ("ticker", "skill", "run_after", "why") if not getattr(args, n)]
        if missing:
            ap.error("보류 기록에는 --ticker --skill --run-after --why 가 모두 필요합니다 (누락: "
                     + ", ".join("--" + m.replace("_", "-") for m in missing) + ")")
        if not _DATE.match(args.run_after):
            ap.error("--run-after 는 YYYY-MM-DD 형식")
        row = {"ticker": args.ticker.upper(), "skill": args.skill.lstrip("/"), "runAfter": args.run_after,
               "why": args.why.strip(), "plan": (args.plan or "").strip(),
               "date": date.today().isoformat(), "recordedAt": now}
    DEFERRALS.parent.mkdir(parents=True, exist_ok=True)
    with DEFERRALS.open("a", encoding="utf-8") as f:
        f.write(json.dumps(row, ensure_ascii=False) + "\n")
    print(("해제: " if row.get("cancel") else "기록: ") + json.dumps(row, ensure_ascii=False))

    # 표의 사유 칸에 바로 반영한다(record_call.py 와 같은 흐름).
    try:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        import render_track_record
        render_track_record.main([])
    except SystemExit:
        pass
    except Exception as e:  # 표 갱신 실패가 기록을 무르지는 않는다
        print(f"⚠️ track-record.md 갱신 실패: {e}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
