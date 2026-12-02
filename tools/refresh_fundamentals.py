#!/usr/bin/env python3
"""실적 지표 캐시 — 실시간 밸류에이션의 **분모**를 SEC XBRL 에서 뽑아 둔다. (TASK-199)

왜 필요한가:
    PER·FCF yield·ROE 는 보고서에 글자로 박혀 있어 주가가 움직여도 그대로였다. 그런데 이
    비율의 분모(EPS·FCF·자기자본)는 분기에 한 번만 바뀐다 — 분모만 캐시해 두면 대시보드가
    실시간 주가로 나눗셈만 하면 된다(LLM·웹 조회 없음).

무엇을 저장하나 (data/_live/fundamentals/{티커}.json · .gitignore):
    ttm        revenue · operatingIncome · netIncome · epsDiluted · operatingCashFlow · capex · fcf (최근 4분기 합)
    latestQ    직전 분기 3개월 값과 전년 동기 — revenueYoyPct · opMarginPct
    balance    equity · cash · longTermDebt · netDebt (최근 분기말)
    ratios     opMarginTtmPct · roePct (TTM 순이익 / 최근 자기자본) · fcfMarginPct
    sharesDiluted   최근 분기 희석 가중평균 주식수 (시가총액 계산용)
    peHistory  pe_history.py 와 같은 10년 회계연도말 PER 분포(min·p25·median10·p75·max)
    asOf       분모 기준일(최근 분기말) · filed(제출일) · form · accn — 화면에 '기준일'로 표시

TTM 계산:
    10-Q 의 현금흐름표는 누적(YTD)으로만 공시된다. 그래서 모든 기간 지표를
        TTM = 직전 회계연도 + 올해 YTD − 작년 같은 기간 YTD
    로 계산한다(최근 공시가 10-K 면 그 연간값이 곧 TTM). 짝이 안 맞으면 값을 비운다 — 추정하지 않는다.
    20-F 만 내는 외국 기업은 분기 XBRL 이 없어 연간값이 TTM 이다(asOf 가 연말).

실행 (저장소 루트):
    python3 tools/refresh_fundamentals.py AOS NVDA     # 지정 종목
    python3 tools/refresh_fundamentals.py --watched    # 감시 대상 전체(watch_metrics 와 같은 목록)
    python3 tools/refresh_fundamentals.py AOS --print  # 저장 후 요약 출력
    감시기(watch_metrics.py)가 새 10-Q/10-K 를 잡거나 캐시가 없을 때 자동으로 부른다.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import fetch_financials as ff  # noqa: E402

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass

REPO_ROOT = Path(__file__).resolve().parent.parent
CACHE_DIR = REPO_ROOT / "data" / "_live" / "fundamentals"

DURATION_KEYS = ("revenue", "operatingIncome", "netIncome", "epsDiluted", "operatingCashFlow", "capex",
                 "grossProfit", "costOfRevenue")
INSTANT_KEYS = ("equity", "cash", "longTermDebt")
PERIODIC_FORMS = ("10-Q", "10-K", "10-Q/A", "10-K/A", "20-F", "20-F/A", "40-F", "40-F/A")
TOL = 10  # 날짜 짝 맞춤 허용 오차(일) — 52/53주 회계연도 대응


def _d(s: str) -> date:
    return date.fromisoformat(s)


def _days(start: str, end: str) -> int:
    return (_d(end) - _d(start)).days


def _near(a: str, b: date, tol: int = TOL) -> bool:
    return abs((_d(a) - b).days) <= tol


# ── 사실(fact) 정리 ──────────────────────────────────────────────────────

def clean_entries(units: list[dict], kind: str) -> list[dict]:
    """정기 공시(10-Q/10-K/20-F)의 엔트리만, 같은 기간은 **가장 늦게 제출된** 값(정정 반영)으로 하나씩."""
    best: dict[tuple, dict] = {}
    for e in units or []:
        if e.get("form") not in PERIODIC_FORMS or e.get("val") is None or not e.get("end"):
            continue
        if kind == "duration" and not e.get("start"):
            continue
        key = (e.get("start"), e["end"]) if kind == "duration" else (e["end"],)
        prev = best.get(key)
        if prev is None or (e.get("filed") or "") >= (prev.get("filed") or ""):
            best[key] = e
    return sorted(best.values(), key=lambda e: (e["end"], e.get("start") or ""))


def pick_tag(node: dict, tags: list[str], unit: str, kind: str) -> tuple[str | None, list[dict]]:
    """후보 태그 중 **가장 최근 기간**까지 값이 있는 태그를 고른다(동률이면 우선순위 앞쪽).
    태그를 섞지 않는다 — 매출 태그가 바뀐 회사에서 옛 태그·새 태그를 더하면 기간이 엇갈린다."""
    best: tuple[str | None, list[dict]] = (None, [])
    best_end = ""
    for tag in tags:
        units = ((node.get(tag) or {}).get("units") or {}).get(unit)
        ents = clean_entries(units, kind)
        if ents and ents[-1]["end"] > best_end:
            best, best_end = (tag, ents), ents[-1]["end"]
    return best


def _find(ents: list[dict], end: date, days: int | None = None, start: date | None = None) -> dict | None:
    for e in reversed(ents):
        if not _near(e["end"], end):
            continue
        if days is not None and abs(_days(e["start"], e["end"]) - days) > TOL:
            continue
        if start is not None and not _near(e["start"], start):
            continue
        return e
    return None


def ttm(ents: list[dict]) -> dict | None:
    """기간 지표 엔트리 → {value, end, filed, form, accn, method}. 짝이 안 맞으면 None."""
    if not ents:
        return None
    end = max(e["end"] for e in ents)
    at_end = [e for e in ents if e["end"] == end]
    cur = max(at_end, key=lambda e: _days(e["start"], e["end"]))  # 가장 긴 기간 = YTD 또는 연간
    span = _days(cur["start"], cur["end"])
    meta = {"end": end, "filed": cur.get("filed", ""), "form": cur.get("form", ""), "accn": cur.get("accn", "")}
    if 340 <= span <= 400:
        return {"value": cur["val"], "method": "annual", **meta}
    s = _d(cur["start"])
    prior = _find(ents, _d(end) - timedelta(days=365), days=span)
    fy = next((e for e in reversed(ents) if 340 <= _days(e["start"], e["end"]) <= 400
               and _near(e["end"], s - timedelta(days=1))), None)
    if prior is None or fy is None:
        return None
    return {"value": fy["val"] + cur["val"] - prior["val"], "method": "fy+ytd-prior", **meta}


def quarter_value(ents: list[dict], end: date) -> float | None:
    """그 날 끝나는 3개월 값. 직접 공시가 없으면 YTD 차감(YTD(end) − YTD(직전 분기말), 같은 시작일)."""
    q = _find(ents, end, days=91)
    if q:
        return q["val"]
    ytd = [e for e in ents if _near(e["end"], end) and _days(e["start"], e["end"]) > 100]
    if not ytd:
        return None
    cur = max(ytd, key=lambda e: _days(e["start"], e["end"]))
    prev_end = end - timedelta(days=91)
    prev = _find(ents, prev_end, start=_d(cur["start"]))
    return cur["val"] - prev["val"] if prev else None


def latest_instant(ents: list[dict]) -> dict | None:
    return max(ents, key=lambda e: e["end"]) if ents else None


# ── 조립 ────────────────────────────────────────────────────────────────

def _pct(a, b) -> float | None:
    if a is None or b in (None, 0):
        return None
    return round(a / b * 100, 2)


def build(facts: dict) -> dict:
    tax_key, tag_key = ff.detect_taxonomy(facts)
    currency = ff.resolve_currency(facts, tax_key, tag_key)
    node = facts.get("facts", {}).get(tax_key, {})
    metrics = {m["key"]: m for m in ff.METRICS}
    out_ttm: dict[str, float | None] = {}
    ends: dict[str, str] = {}  # 지표별 TTM 기준일 — 기준일이 다른 두 값을 나누지 않는다
    tags: dict[str, str | None] = {}
    asof: dict | None = None
    series: dict[str, list[dict]] = {}

    for k in DURATION_KEYS:
        m = metrics[k]
        cands = list(m[tag_key])
        if k == "revenue" and tag_key == "gaap":
            # 카드사·은행의 총매출은 이 태그다(AXP: RevenueFromContract… 는 수수료 매출뿐이라 TTM 이 $44B 로 잡혔다).
            cands = ["RevenuesNetOfInterestExpense", *cands]
        tag, ents = pick_tag(node, cands, ff.unit_for(m, currency), "duration")
        tags[k], series[k] = tag, ents
        t = ttm(ents)
        out_ttm[k] = t["value"] if t else None
        if t:
            ends[k] = t["end"]
        if t and k == "revenue":
            asof = t
    if asof is None:  # 매출이 없으면 순이익 기준일
        t = ttm(series.get("netIncome") or [])
        asof = t
    ocf, capex = out_ttm.get("operatingCashFlow"), out_ttm.get("capex")
    out_ttm["fcf"] = ocf - capex if ocf is not None and capex is not None else None
    base_end = (asof or {}).get("end")

    def same(*keys: str) -> bool:
        return bool(base_end) and all(ends.get(k) == base_end for k in keys)

    # 매출총이익: GrossProfit 태그가 없으면 매출 − 매출원가(기준일이 같을 때만).
    gp = out_ttm.get("grossProfit") if same("grossProfit") else None
    if gp is None and same("revenue", "costOfRevenue"):
        gp = out_ttm["revenue"] - out_ttm["costOfRevenue"]
    out_ttm["grossProfit"] = gp
    out_ttm.pop("costOfRevenue", None)

    balance: dict[str, float | None] = {}
    for k in INSTANT_KEYS:
        m = metrics[k]
        tag, ents = pick_tag(node, m[tag_key], ff.unit_for(m, currency), "instant")
        tags[k] = tag
        li = latest_instant(ents)
        balance[k] = li["val"] if li else None
    debt, cash = balance.get("longTermDebt"), balance.get("cash")
    balance["netDebt"] = debt - cash if debt is not None and cash is not None else None

    sm = metrics["dilutedShares"]
    _, sh = pick_tag(node, sm[tag_key], "shares", "duration")
    shares = None
    if sh:
        end = max(e["end"] for e in sh)
        shares = min((e for e in sh if e["end"] == end), key=lambda e: _days(e["start"], e["end"]))["val"]

    latest_q: dict = {}
    rev = series.get("revenue") or []
    if asof and rev:
        end = _d(asof["end"])
        q_now, q_prev = quarter_value(rev, end), quarter_value(rev, end - timedelta(days=364))
        oi = quarter_value(series.get("operatingIncome") or [], end)
        gq = quarter_value(series.get("grossProfit") or [], end)
        if gq is None and q_now is not None:
            cq = quarter_value(series.get("costOfRevenue") or [], end)
            gq = q_now - cq if cq is not None else None
        latest_q = {
            "end": asof["end"],
            "revenue": q_now,
            "revenuePrevYear": q_prev,
            "revenueYoyPct": round((q_now / q_prev - 1) * 100, 2) if q_now and q_prev else None,
            "opMarginPct": _pct(oi, q_now),
            "grossMarginPct": _pct(gq, q_now),
        }

    return {
        "currency": currency,
        "taxonomy": tax_key,
        "asOf": {k: (asof or {}).get(k) for k in ("end", "filed", "form", "accn", "method")},
        "ttm": out_ttm,
        "latestQ": latest_q,
        "balance": balance,
        "sharesDiluted": shares,
        "ratios": {
            "opMarginTtmPct": _pct(out_ttm.get("operatingIncome"), out_ttm.get("revenue")),
            "roePct": _pct(out_ttm.get("netIncome"), balance.get("equity")),
            "fcfMarginPct": _pct(out_ttm.get("fcf"), out_ttm.get("revenue")),
            "grossMarginTtmPct": _pct(gp, out_ttm.get("revenue")),
            # 이익의 질 — 영업현금흐름 / 순이익 (같은 기준일일 때만)
            "ocfToNetIncome": round(ocf / out_ttm["netIncome"], 3)
            if same("operatingCashFlow", "netIncome") and out_ttm.get("netIncome") else None,
        },
        "tags": tags,
    }


def pe_band(ticker: str, facts: dict) -> dict | None:
    """pe_history.py 와 같은 10년 회계연도말 PER 분포. 실패하면 None(캐시의 다른 값은 유효)."""
    try:
        import pe_history as ph
        tax_key, tag_key = ff.detect_taxonomy(facts)
        currency = ff.resolve_currency(facts, tax_key, tag_key)
        annual, _ = ff.build_annual(facts, 10, tax_key, tag_key, currency)
        sym = ph.LOCAL_LISTING.get(ticker, ticker)
        prices, splits = ph._yahoo_monthly(sym)
        s = ph.summarize(ph.build_rows(annual, prices, splits))
        return {k: s[k] for k in ("years", "min", "p25", "median10", "p75", "max")} | {"priceSymbol": sym}
    except Exception:  # noqa: BLE001 — PER 분포는 보조 정보다
        return None


def refresh(ticker: str) -> dict:
    t = ticker.strip().upper()
    cik, name = ff.resolve_cik(t)
    facts = ff.http_get_json(ff.SEC_FACTS_URL.format(cik=cik), timeout=60)
    payload = {"ticker": t, "cik": cik, "companyName": name,
               "generatedAt": datetime.now(timezone.utc).isoformat(timespec="seconds"),
               **build(facts), "peHistory": pe_band(t, facts)}
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = CACHE_DIR / f"{t}.json"
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)
    return payload


def read_cache(ticker: str) -> dict | None:
    try:
        return json.loads((CACHE_DIR / f"{ticker.upper()}.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def _money(v) -> str:
    if v is None:
        return "—"
    a = abs(v)
    return f"{v / 1e9:,.2f}B" if a >= 1e9 else f"{v / 1e6:,.1f}M"


def summary_line(p: dict) -> str:
    a, t, r, q = p["asOf"], p["ttm"], p["ratios"], p.get("latestQ") or {}
    pe = p.get("peHistory") or {}
    return (f"{p['ticker']}  기준 {a.get('end')} ({a.get('form')} {a.get('filed')} · {a.get('method')})  "
            f"매출TTM {_money(t.get('revenue'))} · EPS TTM {t.get('epsDiluted') if t.get('epsDiluted') is None else round(t['epsDiluted'], 2)} · "
            f"FCF TTM {_money(t.get('fcf'))} · 영업이익률 {r.get('opMarginTtmPct')}% · ROE {r.get('roePct')}% · "
            f"분기 매출 YoY {q.get('revenueYoyPct')}% · PER 10년 {pe.get('min')}~{pe.get('median10')}~{pe.get('p75')}x")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="실적 지표 캐시 (TASK-199)")
    ap.add_argument("tickers", nargs="*")
    ap.add_argument("--watched", action="store_true", help="감시 대상 전체")
    ap.add_argument("--print", action="store_true", help="요약 출력")
    args = ap.parse_args(argv)
    tickers = [t.upper() for t in args.tickers]
    if args.watched:
        import watch_metrics as wm
        tickers += wm.targets_today()
    if not tickers:
        ap.error("티커 또는 --watched 가 필요합니다")
    fails = 0
    for t in dict.fromkeys(tickers):
        try:
            p = refresh(t)
            print(summary_line(p) if args.print else f"✔ {t} 기준 {p['asOf'].get('end')}")
        except (SystemExit, Exception) as e:  # noqa: BLE001 — 한 종목 실패가 나머지를 막지 않는다
            fails += 1
            print(f"✖ {t}: {e}", file=sys.stderr)
    return 1 if fails and fails == len(set(tickers)) else 0


if __name__ == "__main__":
    sys.exit(main())
