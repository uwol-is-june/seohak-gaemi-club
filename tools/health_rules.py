#!/usr/bin/env python3
"""건강도·래더 조건의 기계 판정 규칙 — `[rule: 지표 연산자 값]` (TASK-200)

왜 필요한가:
    `--health-check "10-Q 매출 YoY +8% 이상 | 미정"` 은 자유 텍스트라 사람이 스킬을 돌려야만 상태가 바뀌었다.
    공시 지표로 판정할 수 있는 조건에 규칙을 덧붙이면, 감시기(watch_metrics.py)가 새 분기 캐시
    (refresh_fundamentals.py)로 판정해 **상태가 바뀔 때만** 경보를 낸다.

문법 (조건 문구 안 어디든 · 대소문자 무관):
    --health-check "10-Q 매출 YoY +8% 이상 [rule: rev_yoy >= 8] | 충족"
    --tranche "2차 ≤$200 (44%) — AND 분기 매출 YoY +20% 이상 [rule: rev_yoy >= 20]"
    여러 규칙은 `and` 로: [rule: rev_yoy >= 8 and op_margin_q >= 18]

🔴 판정 결과는 판단 기록부에 쓰지 않는다 — 사람(스킬)의 판단은 그대로 두고 경보로만 알린다.

어휘 (전부 refresh_fundamentals 캐시 필드 · 단위를 이름에 박는다):
"""
from __future__ import annotations

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

# 지표 이름 → (캐시 경로, 배율, 설명). 금액은 $B(10억) 단위로 적는다 — 원 단위 숫자를 사람이 쓰면 자릿수를 틀린다.
METRICS: dict[str, tuple[tuple[str, ...], float, str]] = {
    "rev_yoy": (("latestQ", "revenueYoyPct"), 1, "직전 분기 매출 YoY %"),
    "op_margin_q": (("latestQ", "opMarginPct"), 1, "직전 분기 영업이익률 %"),
    "op_margin": (("ratios", "opMarginTtmPct"), 1, "TTM 영업이익률 %"),
    "gm_q": (("latestQ", "grossMarginPct"), 1, "직전 분기 GAAP 매출총이익률 %"),
    "gm": (("ratios", "grossMarginTtmPct"), 1, "TTM GAAP 매출총이익률 %"),
    "ocf_ni": (("ratios", "ocfToNetIncome"), 1, "TTM 영업현금흐름 / 순이익 (배)"),
    "fcf_margin": (("ratios", "fcfMarginPct"), 1, "TTM FCF 마진 %"),
    "roe": (("ratios", "roePct"), 1, "ROE % (TTM 순이익 / 최근 자기자본)"),
    "eps_ttm": (("ttm", "epsDiluted"), 1, "TTM 희석 EPS (보고통화)"),
    "rev_ttm_b": (("ttm", "revenue"), 1e-9, "TTM 매출 (십억 · 보고통화)"),
    "fcf_ttm_b": (("ttm", "fcf"), 1e-9, "TTM FCF (십억 · 보고통화)"),
    "op_income_ttm_b": (("ttm", "operatingIncome"), 1e-9, "TTM 영업이익 (십억 · 보고통화)"),
    "net_debt_b": (("balance", "netDebt"), 1e-9,
                   "순부채 = 장기부채 − 현금성자산 (십억 · 보고통화 · 단기차입·단기투자 미포함 — '순현금'은 net_debt_b <= 0. 유가증권을 많이 쥔 회사(NVDA 등)는 과대)"),
}
__doc__ += "\n".join(f"    {k:<16} {v[2]}" for k, v in METRICS.items()) + "\n"

OPS = {">=": lambda a, b: a >= b, "<=": lambda a, b: a <= b, ">": lambda a, b: a > b, "<": lambda a, b: a < b}

RULE_RE = re.compile(r"\[\s*rule\s*:\s*([^\]]+)\]", re.I)
TERM_RE = re.compile(r"^\s*([a-z_]+)\s*(>=|<=|>|<)\s*(-?\d+(?:\.\d+)?)\s*$", re.I)


class RuleError(ValueError):
    pass


def extract(text: str) -> tuple[str, str | None]:
    """조건 문구 → (규칙을 뺀 문구, 규칙 문자열 또는 None). 규칙이 둘 이상이면 오류."""
    found = RULE_RE.findall(text or "")
    if len(found) > 1:
        raise RuleError(f"규칙은 조건 하나에 하나만 — 여러 항은 'and' 로 잇는다: {text!r}")
    clean = RULE_RE.sub("", text or "").strip()
    clean = re.sub(r"\s{2,}", " ", clean)
    return clean, (found[0].strip() if found else None)


def parse(rule: str) -> list[tuple[str, str, float]]:
    """'rev_yoy >= 8 and op_margin_q >= 18' → [(지표, 연산자, 값)]. 모르는 지표·연산자는 RuleError."""
    terms = []
    for part in re.split(r"\s+and\s+", rule.strip(), flags=re.I):
        m = TERM_RE.match(part)
        if not m:
            raise RuleError(f"규칙 형식 오류: {part!r} — '지표 >= 값' 꼴이어야 한다 (연산자 >= <= > <)")
        name, op, val = m.group(1).lower(), m.group(2), float(m.group(3))
        if name not in METRICS:
            raise RuleError(f"모르는 지표 {name!r} — 쓸 수 있는 지표: {', '.join(METRICS)}")
        terms.append((name, op, val))
    return terms


def metric_value(fund: dict | None, name: str) -> float | None:
    path, scale, _ = METRICS[name]
    node = fund
    for key in path:
        node = (node or {}).get(key) if isinstance(node, dict) else None
    return node * scale if isinstance(node, (int, float)) else None


def evaluate(rule: str, fund: dict | None) -> dict:
    """규칙 → {status: met|unmet|pending, values: {지표: 값}, asOf}. 값이 하나라도 없으면 pending(판정 불가)."""
    terms = parse(rule)
    values: dict[str, float | None] = {}
    ok = True
    missing = False
    for name, op, val in terms:
        v = metric_value(fund, name)
        values[name] = None if v is None else round(v, 4)
        if v is None:
            missing = True
        elif not OPS[op](v, val):
            ok = False
    status = "unmet" if not ok else "pending" if missing else "met"
    asof = (fund or {}).get("asOf") or {}
    return {"status": status, "values": values, "asOfEnd": asof.get("end"), "asOfFiled": asof.get("filed"),
            "asOfForm": asof.get("form")}


def describe_values(values: dict) -> str:
    return " · ".join(f"{k} {'—' if v is None else f'{v:,.2f}'}" for k, v in values.items())


# ── 규칙화 후보 제안 (기존 논제 이관용) ────────────────────────────────────

# 캐시는 **연결(전사) GAAP** 값뿐이다. 세그먼트·조정(non-GAAP)·환율중립·가이던스 조건에 전사 지표를 매칭하면
# 다른 것을 판정하게 된다(2026-12-02 실측 오탐: "북미 온수기 매출 YoY"→rev_yoy · "조정 영업이익률"→op_margin_q).
_EXCLUDE = re.compile(
    r"조정|non-?GAAP|유기|세그먼트|사업부|부문|Cloud|AWS|광고|Search|Connectivity|Gov|Comm|Mission|북미|온수기|"
    r"재고|\bDC\b|서비스|CER|\bcc\b|가이던스|정규화|백로그|수주|Mounjaro|Wegovy|합산|인크레틴|IO\b|EM\b",
    re.I)
_NUM = r"([+−-]?\d+(?:\.\d+)?)"
_SUGGEST = [
    (re.compile(r"(?:매출\s*총\s*이익률|\bGM\b)", re.I), "gm_q"),
    (re.compile(r"영업\s*이익률", re.I), "op_margin_q"),
    (re.compile(r"매출\s*(?:YoY|성장률?|증가율?)", re.I), "rev_yoy"),
    (re.compile(r"\bROE\b", re.I), "roe"),
    (re.compile(r"FCF\s*마진", re.I), "fcf_margin"),
    (re.compile(r"(?:OCF|영업\s*현금(?:흐름)?)\s*/\s*순이익", re.I), "ocf_ni"),
]


def _op_and_num(tail: str) -> tuple[str, str] | None:
    """지표 뒤 문구에서 (연산자, 숫자). '≥22%' · '22% 이상' · '12%+' · '≤ 35%' 를 읽는다."""
    m = re.search(r"(≥|>=|≤|<=|>|<)\s*" + _NUM, tail)
    if m:
        op = {"≥": ">=", "≤": "<="}.get(m.group(1), m.group(1))
        return op, m.group(2)
    m = re.search(_NUM + r"\s*(?:%|x|배)?\s*(이상|이하|초과|미만|\+)?", tail)
    if not m:
        return None
    word = m.group(2)
    op = {"이상": ">=", "초과": ">", "이하": "<=", "미만": "<", "+": ">="}.get(word or "")
    if op is None:  # 방향어가 없는 숫자(예: 괄호 속 현재값)는 규칙으로 읽지 않는다
        return None
    return op, m.group(1)


def survey() -> dict:
    """살아있는 논제의 조건(건강도 근거 + 래더 AND)을 훑어 규칙 보유·후보·불가로 분류한다(이관 확인용).
    자동으로 기록부를 고치지 않는다 — 다음 스킬 실행 때 사람이 확인해 붙인다(append-only)."""
    from datetime import datetime, timedelta, timezone
    from watch_metrics import targets_today, watch_targets  # noqa: F401
    from render_track_record import group_theses
    from score_calls import load_calls

    today = datetime.now(timezone(timedelta(hours=9))).date()
    rows: list[dict] = []
    seen: set[tuple[str, str]] = set()
    for t, g in sorted(group_theses(load_calls(), today).items()):
        for c in g["active"]:
            if c.get("call") == "avoid":
                continue
            conds = [(hc["cond"], hc.get("rule")) for hc in c.get("healthChecks") or []]
            for raw in (c.get("target") or {}).get("tranches") or []:
                text, rule = extract(raw)
                m = re.search(r"AND\b\s*[:：]?\s*(.+)$", text)
                if m:
                    conds.append((m.group(1).strip(), rule))
            for cond, rule in conds:
                if (t, cond) in seen:
                    continue
                seen.add((t, cond))
                rows.append({"ticker": t, "cond": cond, "rule": rule, "suggest": None if rule else suggest(cond)})
    has = sum(1 for r in rows if r["rule"])
    cand = sum(1 for r in rows if r["suggest"])
    return {"rows": rows, "total": len(rows), "withRule": has, "suggestable": cand}


def main(argv: list[str] | None = None) -> int:
    import argparse
    ap = argparse.ArgumentParser(description="기계 판정 규칙 — 어휘 출력 · 살아있는 논제 이관 후보 (TASK-200)")
    ap.add_argument("--survey", action="store_true", help="살아있는 논제 조건 중 규칙화 후보와 비율")
    args = ap.parse_args(argv)
    if not args.survey:
        print(__doc__)
        return 0
    s = survey()
    for r in s["rows"]:
        mark = f"규칙 {r['rule']}" if r["rule"] else f"후보 [rule: {r['suggest']}]" if r["suggest"] else "—"
        print(f"  {r['ticker']:<6} {mark:<34} {r['cond']}")
    n = s["total"] or 1
    print(f"\n조건 {s['total']}개 · 규칙 보유 {s['withRule']} ({s['withRule'] / n:.0%}) · "
          f"후보 {s['suggestable']} ({s['suggestable'] / n:.0%}) · 기계 판정 가능 합계 "
          f"{(s['withRule'] + s['suggestable']) / n:.0%}")
    return 0


def suggest(cond: str) -> str | None:
    """자유 텍스트 조건에서 규칙 후보를 뽑는다(사람 확인용 — 자동 적용하지 않는다).
    세그먼트·조정·가이던스 조건은 후보를 내지 않는다. 지표가 여럿이면 'and' 로 잇는다."""
    if _EXCLUDE.search(cond or ""):
        return None
    terms: list[str] = []
    for rx, name in _SUGGEST:
        m = rx.search(cond)
        if not m:
            continue
        on = _op_and_num(cond[m.end():m.end() + 24])
        if on:
            terms.append(f"{name} {on[0]} {on[1].replace('−', '-').lstrip('+')}")
    if re.search(r"순현금|무차입|현금\s*>\s*총?차입", cond or ""):
        terms.append("net_debt_b <= 0")
    return " and ".join(terms) or None


if __name__ == "__main__":
    sys.exit(main())
