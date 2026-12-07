#!/usr/bin/env python3
"""지표 상시 감시기 — 살아있는 논제 종목의 가격·공시를 매일 보고 경보를 낸다. (TASK-198)

왜 필요한가:
    보고서의 숫자는 스킬을 돌린 날에 박제된다. 그래서 "지금 다시 돌려야 하나?"를 사람이
    감으로 정해야 했다. 이 도구는 LLM 없이(토큰 0) 기계로 판정 가능한 사건만 잡아서
    대시보드에 `🚨 {사건} → {권장 스킬}` 로 띄운다. **스킬은 사람이 돌린다** — 자동 실행 없음.

판정하지 않는 것(설계상):
    - 내재가치·건강도·티어는 다시 계산하지 않는다(주가를 따라 IV 를 움직이면 추격이 자동화된다).
    - 밴드 이탈(bandDrift)은 대시보드 '갱신 필요' 칩이 이미 판정한다 — 중복하지 않는다.

트리거:
    가격 (Yahoo 일봉 미조정 종가 · 마지막 종가 기준)
      move-1d    당일 ±7% 이상                                   high · /news-pulse
      move-5d    5거래일 ±12% 이상                                mid  · /news-pulse
      ladder     종가 ≤ 다음 미집행 차수 가격                     high · /thesis-tracker (조건 확인 후 집행)
      no-chase   종가 > 추격 금지선                               mid  · (안내만)
    공시 (SEC data.sec.gov/submissions · 마지막 콜 이후 · 최근 LOOKBACK_DAYS 일)
      filing     10-Q · 10-K · 20-F · 40-F                        high · /thesis-tracker 분기검토
      8-K        2.02 실적 발표 · 4.02 재무제표 신뢰 철회         high · /earnings-team · /news-pulse
                 1.01·2.01 M&A · 2.05 구조조정 · 2.06 손상 ·
                 5.02 경영진 변동                                 mid  · /news-pulse

해소:
    조건이 사라지면 다음 실행에서 자동으로 빠진다. 사건 날짜 이후 그 종목에 새 콜이 기록됐으면
    (= 사람이 스킬을 돌려 판단을 갱신했으면) 확인한 것으로 보고 뺀다.

감시 대상:
    토스 체결상 보유 종목 + 살아있는 판단 중 회피(avoid)가 아닌 것이 하나라도 있는 종목.
    (render_track_record.group_theses 와 같은 '살아있는 판단' 규칙)

출력:
    data/_live/alerts.json — 스냅샷(매 실행 덮어씀). 🔴 .gitignore 대상: 보유 종목이 드러나고
    저장소는 public 이다. 경보마다 firstSeen 을 이전 스냅샷에서 이어받는다.

실행 (저장소 루트):
    python3 tools/watch_metrics.py              # 판정 + 저장 + 요약 출력
    python3 tools/watch_metrics.py --dry-run    # 저장하지 않고 출력만
    python3 tools/watch_metrics.py --json       # 스냅샷 JSON 을 stdout 으로
    Stop 훅(commit_reports.py)이 하루 1회(WATCH_EVERY_HOURS) 백그라운드로 돌린다.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from render_track_record import group_theses  # noqa: E402
from score_calls import load_calls  # noqa: E402
from sync_toss_trades import load_trades, positions as trade_positions  # noqa: E402

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass

REPO_ROOT = Path(__file__).resolve().parent.parent
LIVE_DIR = REPO_ROOT / "data" / "_live"
ALERTS = LIVE_DIR / "alerts.json"
ACKS = LIVE_DIR / "alert-acks.json"  # 대시보드 '확인' (TASK-198 후속)
LEDGER = REPO_ROOT / "data" / "calls.jsonl"
CIK_CACHE = REPO_ROOT / "data" / "sec-cik-map.json"

KST = timezone(timedelta(hours=9))

# ── 임계값 ───────────────────────────────────────────────────────────────
MOVE_1D_PCT = 7.0
MOVE_5D_PCT = 12.0
PE_MIN_YEARS = 5  # PER 범위 판정에 필요한 최소 회계연도 수
LOOKBACK_DAYS = 120  # 공시는 이보다 오래된 것은 보지 않는다(오래 방치된 논제가 경보로 도배되지 않게)

PERIODIC_FORMS = {"10-Q", "10-K", "20-F", "40-F", "10-Q/A", "10-K/A"}
# 8-K Item → (등급, 설명, 권장 스킬)
ITEMS_8K: dict[str, tuple[str, str, str]] = {
    "2.02": ("high", "실적 발표", "/earnings-team"),
    "4.02": ("high", "재무제표 신뢰 철회(정정)", "/news-pulse"),
    "1.01": ("mid", "중요 계약 체결", "/news-pulse"),
    "2.01": ("mid", "자산 인수·처분 완료", "/news-pulse"),
    "2.05": ("mid", "구조조정", "/news-pulse"),
    "2.06": ("mid", "자산 손상", "/news-pulse"),
    "5.02": ("mid", "경영진·이사 변동", "/news-pulse"),
}

SEC_TICKERS_URL = "https://www.sec.gov/files/company_tickers.json"
SEC_SUBMISSIONS_URL = "https://data.sec.gov/submissions/CIK{cik}.json"
try:
    from fetch_financials import SEC_USER_AGENT  # noqa: E402
except Exception:  # noqa: BLE001
    SEC_USER_AGENT = "AI-Berkshire-Research (contact via repo owner)"


# ── 래더 (dashboard/lib/tranche.ts nextOpenTranchePrice 와 같은 규칙) ──────

_PRICE_RE = re.compile(r"\$\s*([0-9][\d,]*(?:\.\d+)?)")
_SEQ_RE = re.compile(r"^(\d+)\s*차")
_NOTE_RE = re.compile(r"^AND\s*[:：]", re.I)
_TAIL_RE = re.compile(r"\s[—–]\s")
_EXEC_RE = re.compile(r"집행\s*(완료|됨)|체결\s*\d{4}-\d{2}-\d{2}")  # tranche.ts EXECUTED_RE 와 같다


def parse_tranche(raw: str) -> dict:
    """래더 한 줄 → {label, price, condition, executed, note}. 정본 파서는 tranche.ts 이고,
    여기선 '다음 매수가'와 그 조건만 필요하므로 그 부분만 같은 규칙으로 뽑는다."""
    text = (raw or "").strip()
    if _NOTE_RE.match(text):
        return {"label": "공통 조건", "price": None, "condition": _NOTE_RE.sub("", text).strip() or None,
                "executed": False, "note": True}
    parts = _TAIL_RE.split(text)
    head, tail = parts[0].strip(), " — ".join(parts[1:]).strip()
    cond = None
    if tail and not re.match(r"^조건\s*없음", tail):
        cond = re.sub(r"^AND\b\s*[:：]?\s*", "", tail, flags=re.I).strip() or None
    pm = _PRICE_RE.search(head)
    price = float(pm.group(1).replace(",", "")) if pm else None
    sm = _SEQ_RE.match(head)
    label = f"{sm.group(1)}차" if sm else (re.split(r"[≤<]|\$", head)[0].strip(" :：-") or head)
    return {"label": label, "price": price, "condition": cond, "executed": bool(_EXEC_RE.search(text)),
            "note": price is None}


def next_open_tranche(tranches: list[str] | None) -> dict | None:
    """아직 안 산 차수 중 최상단(가장 비싼) — 다음 매수가. 래더 공통 조건(AND:)이 있으면 그 차수에 붙인다."""
    if not tranches:
        return None
    parsed = [parse_tranche(t) for t in tranches]
    common = [p["condition"] for p in parsed if p["note"] and p["condition"]]
    open_ = [p for p in parsed if not p["note"] and not p["executed"]]
    if not open_:
        return None
    top = max(open_, key=lambda p: p["price"])
    conds = [c for c in [top["condition"], *common] if c]
    return {**top, "conditions": conds}


# ── 감시 대상 ────────────────────────────────────────────────────────────

def watch_targets(calls: list[dict], held: set[str], today: date) -> dict[str, dict]:
    """티커 → {call: 래더·추격금지를 읽을 콜(없으면 None), lastCallDate, held}."""
    out: dict[str, dict] = {}
    for t, g in group_theses(calls, today).items():
        active = g["active"]
        live = [c for c in active if c.get("call") != "avoid"]
        if not live and t not in held:
            continue
        # 래더는 최신 판단 중 가격 차수가 있는 첫 콜에서 읽는다(관망=진입 래더 · 보유=증액 래더).
        ladder_call = next((c for c in live if (c.get("target") or {}).get("tranches")), live[0] if live else None)
        last_date = max(c.get("date", "") for c in g["all"])
        out[t] = {"call": ladder_call, "live": live, "lastCallDate": last_date, "held": t in held}
    for t in held - out.keys():
        out[t] = {"call": None, "live": [], "lastCallDate": "", "held": True}
    return out


# ── 조건 규칙 판정 (TASK-200) ────────────────────────────────────────────

def rule_alerts(ticker: str, live: list[dict], fund: dict | None) -> tuple[list[dict], list[dict]]:
    """살아있는 판단의 `[rule: ...]` 조건을 실적 캐시로 판정한다. 반환 (경보, 판정 기록).

    경보는 **기록된 상태와 기계 판정이 다를 때만**:
      기록 충족·미정 → 기계 미충족 : high (레드라인 조건이면 '매도 처방 후보')
      기록 미충족     → 기계 충족   : mid  (조건 회복)
      래더 AND 조건   → 기계 충족   : mid  (그 차수 집행 조건 충족 — 가격은 따로 본다)
    🔴 판정은 판단 기록부에 쓰지 않는다. 사건일 = 분모 공시 제출일 — 그 뒤 콜이 기록되면 사람이 본 것으로 본다."""
    import health_rules as hr
    from record_call import is_redline_cond

    if not fund or not (fund.get("asOf") or {}).get("filed"):
        return [], []
    asof = fund["asOf"]
    since = asof["filed"]
    basis = f"{asof.get('form') or ''} {asof.get('end')} 기준".strip()
    alerts: list[dict] = []
    checks: list[dict] = []
    seen: set[str] = set()
    for c in live:
        for hc in c.get("healthChecks") or []:
            rule = hc.get("rule")
            if not rule or hc["cond"] in seen:
                continue
            seen.add(hc["cond"])
            try:
                res = hr.evaluate(rule, fund)
            except hr.RuleError:
                continue
            checks.append({"ticker": ticker, "kind": "health", "cond": hc["cond"], "rule": rule,
                           "recorded": hc.get("status"), "machine": res["status"], "values": res["values"],
                           "asOfEnd": res["asOfEnd"], "asOfFiled": res["asOfFiled"]})
            vals = hr.describe_values(res["values"])
            if res["status"] == "unmet" and hc.get("status") in ("met", "pending"):
                red = is_redline_cond(hc["cond"])
                alerts.append(_alert(
                    ticker, "rule", "high", since,
                    f"{'레드라인 ' if red else ''}조건 깨짐: {hc['cond']}",
                    f"{vals} ({basis}) — 기록 '{'충족' if hc['status'] == 'met' else '미정'}'"
                    + (" · 매도 처방 후보" if red else ""),
                    "/thesis-tracker", key=f"{hc['cond']}:unmet"))
            elif res["status"] == "met" and hc.get("status") == "unmet":
                alerts.append(_alert(ticker, "rule", "mid", since, f"조건 회복: {hc['cond']}",
                                     f"{vals} ({basis}) — 기록 '미충족'", "/thesis-tracker",
                                     key=f"{hc['cond']}:met"))
        for raw in (c.get("target") or {}).get("tranches") or []:
            p = parse_tranche(raw)
            try:
                text, rule = hr.extract(raw)
            except hr.RuleError:
                continue
            if not rule or p["executed"] or raw in seen:
                continue
            seen.add(raw)
            try:
                res = hr.evaluate(rule, fund)
            except hr.RuleError:
                continue
            checks.append({"ticker": ticker, "kind": "tranche", "cond": text, "rule": rule, "recorded": None,
                           "machine": res["status"], "values": res["values"],
                           "asOfEnd": res["asOfEnd"], "asOfFiled": res["asOfFiled"]})
            if res["status"] == "met":
                price = f" ≤${p['price']:,.0f}" if p["price"] else ""
                alerts.append(_alert(ticker, "rule", "mid", since, f"{p['label']}{price} 집행 조건 충족",
                                     f"{hr.describe_values(res['values'])} ({basis}) — 가격 도달은 별도",
                                     "", key=f"tranche:{p['label']}"))
    return alerts, checks


def targets_today() -> list[str]:
    """오늘 기준 감시 대상 티커 목록(refresh_fundamentals --watched 용)."""
    today = datetime.now(KST).date()
    held = {t.upper() for t in trade_positions(load_trades())}
    return sorted(watch_targets(load_calls(), held, today))


# ── 가격 트리거 ──────────────────────────────────────────────────────────

def _pct(a: float, b: float) -> float:
    # 경계값(정확히 ±7%)이 부동소수점 오차로 6.9999…% 가 되지 않게 반올림한다.
    return round((a / b - 1) * 100, 6)


def price_alerts(ticker: str, closes: list[tuple[str, float]], call: dict | None) -> list[dict]:
    """일봉 종가 [(날짜, 종가)] 오름차순 → 가격 경보 목록."""
    if len(closes) < 2:
        return []
    out: list[dict] = []
    last_d, last = closes[-1]
    prev = closes[-2][1]

    d1 = _pct(last, prev)
    if abs(d1) >= MOVE_1D_PCT:
        out.append(_alert(ticker, "move-1d", "high", last_d,
                          f"당일 {d1:+.1f}%", f"{last_d} 종가 ${last:,.2f} (전일 ${prev:,.2f})", "/news-pulse"))
    if len(closes) >= 6:
        base_d, base = closes[-6]
        d5 = _pct(last, base)
        if abs(d5) >= MOVE_5D_PCT and abs(d1) < MOVE_1D_PCT:  # 당일 급변이 이미 잡혔으면 중복하지 않는다
            out.append(_alert(ticker, "move-5d", "mid", last_d,
                              f"5거래일 {d5:+.1f}%", f"{base_d} ${base:,.2f} → {last_d} ${last:,.2f}", "/news-pulse"))

    target = (call or {}).get("target") or {}
    nt = next_open_tranche(target.get("tranches"))
    if nt and last <= nt["price"]:
        # 터치가 시작된 날 — 연속으로 밴드 안에 있던 첫 날(확인 판정의 기준일)
        since = last_d
        for d, c in reversed(closes):
            if c > nt["price"]:
                break
            since = d
        # 콜 자체가 이미 그 차수 아래에서 내려진 판단이면 그 콜이 터치를 확인한 것이다(2026-12-02 TSM).
        pac = (call or {}).get("priceAtCall")
        if isinstance(pac, (int, float)) and pac <= nt["price"] and call.get("date"):
            since = min(since, call["date"])
        cond = (" · 집행 전 확인: " + " / ".join(nt["conditions"])) if nt["conditions"] else " · 조건 없음"
        out.append(_alert(ticker, "ladder", "high", since,
                          f"{nt['label']} ≤${nt['price']:,.0f} 도달",
                          f"종가 ${last:,.2f}{cond}", "/thesis-tracker", key=nt["label"]))

    nc = target.get("noChaseAbove")
    if isinstance(nc, (int, float)) and nc > 0 and last > nc:
        since = last_d
        for d, c in reversed(closes):
            if c <= nc:
                break
            since = d
        # 콜을 낼 때 이미 금지선 위였으면 그 콜이 확인한 상태다 — 조회 창(30일)보다 긴 돌파도 새 경보로 오인하지 않게.
        pac = (call or {}).get("priceAtCall")
        if isinstance(pac, (int, float)) and pac > nc and call.get("date"):
            since = min(since, call["date"])
        out.append(_alert(ticker, "no-chase", "mid", since,
                          f"추격 금지선 ${nc:,.0f} 위", f"종가 ${last:,.2f} ({_pct(last, nc):+.1f}%) — 매수 금지 구간",
                          ""))
    return out


# ── 시세 ────────────────────────────────────────────────────────────────

def fetch_closes(ticker: str, days: int = 30) -> list[tuple[str, float]] | None:
    """최근 일봉 종가 [(YYYY-MM-DD, close)] 오름차순.

    🔴 Yahoo 일봉은 **가장 최근 거래일의 close 가 None** 으로 오는 때가 있다(2026-12-02 실측: POWL 12-01 봉이
    비어 있어 같은 감시가 실행마다 기준일이 하루씩 갈렸다 — 당일 +10.9% 경보가 떴다 사라졌다). 같은 응답의
    meta.regularMarketPrice/regularMarketTime 은 채워져 있으므로 그 날짜의 종가를 메타로 채운다.
    장중이면 그 값은 '현재가'다 — 감시는 그 시점의 가격으로 판정한다."""
    from score_calls import to_yahoo_symbol
    sym = to_yahoo_symbol(ticker)
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range={days}d&interval=1d"
    data = _http_json(url, "Mozilla/5.0")
    try:
        res = data["chart"]["result"][0]
    except (TypeError, KeyError, IndexError):
        return None
    ts = res.get("timestamp") or []
    cl = ((res.get("indicators") or {}).get("quote") or [{}])[0].get("close") or []
    by_day: dict[str, float] = {}
    for t, c in zip(ts, cl):
        if isinstance(t, (int, float)) and isinstance(c, (int, float)):
            by_day[datetime.fromtimestamp(int(t), timezone.utc).date().isoformat()] = float(c)
    meta = res.get("meta") or {}
    px, mt = meta.get("regularMarketPrice"), meta.get("regularMarketTime")
    if isinstance(px, (int, float)) and isinstance(mt, (int, float)):
        d = datetime.fromtimestamp(int(mt), timezone.utc).date().isoformat()
        if d not in by_day and (not by_day or d > max(by_day)):
            by_day[d] = float(px)
    out = sorted(by_day.items())
    return out or None


# ── PER 범위 트리거 (TASK-199) ───────────────────────────────────────────

def pe_alerts(ticker: str, closes: list[tuple[str, float]], fund: dict | None) -> list[dict]:
    """현재가 / TTM EPS 가 10년 회계연도말 PER 분포의 최저 아래 또는 75분위 위면 경보(재검산 권장).
    USD 보고 기업만 — 주가(USD)와 EPS 통화가 다르면 나눗셈이 무의미하다."""
    if not fund or fund.get("currency") != "USD" or not closes:
        return []
    eps = (fund.get("ttm") or {}).get("epsDiluted")
    band = fund.get("peHistory") or {}
    if not isinstance(eps, (int, float)) or eps <= 0 or "min" not in band or "p75" not in band:
        return []
    # 이력이 짧으면 '10년 분포'가 아니다(VRT 4년 — 상장 초기 적자·고PER 해가 분포를 지배한다).
    if (band.get("years") or 0) < PE_MIN_YEARS:
        return []
    ttm_ = fund.get("ttm") or {}
    ni, oi = ttm_.get("netIncome"), ttm_.get("operatingIncome")
    # 순이익 > 영업이익 = 지분 평가이익 등 영업 외 이익이 EPS 를 부풀리는 중(2026-12 AMZN·GOOGL — 순이익이
    # 영업이익의 1.3~1.5배). 그 EPS 로 잰 '싸다'는 착시라 최저 아래 경보는 내지 않는다(고평가 쪽은 오히려 보수적이라 유지).
    inflated = isinstance(ni, (int, float)) and isinstance(oi, (int, float)) and oi > 0 and ni > oi

    def zone(px: float) -> str | None:
        pe = px / eps
        return "below-min" if pe < band["min"] else "above-p75" if pe > band["p75"] else None

    last_d, last = closes[-1]
    z = zone(last)
    if z is None or (z == "below-min" and inflated):
        return []
    since = last_d
    for d, c in reversed(closes):
        if zone(c) != z:
            break
        since = d
    pe = last / eps
    asof = (fund.get("asOf") or {}).get("end")
    if z == "below-min":
        title = f"PER {pe:.1f}x — 10년 최저 {band['min']}x 아래"
        detail = f"EPS TTM {eps:.2f} ({asof} 기준) — 싸진 것인지 이익이 꺾일 것인지 재검산"
    else:
        title = f"PER {pe:.1f}x — 10년 75분위 {band['p75']}x 위"
        detail = f"EPS TTM {eps:.2f} ({asof} 기준) — 내재가치 가정(목표 PER)과 괴리 확인"
    return [_alert(ticker, "pe-band", "mid", since, title, detail, "/thesis-tracker", key=z)]


def maybe_refresh_fundamentals(ticker: str, filings: list[dict] | None) -> dict | None:
    """캐시가 없거나 캐시 기준보다 새 정기 공시(10-Q/10-K/20-F)가 있으면 그 종목만 다시 받는다.
    XBRL 반영이 공시보다 며칠 늦을 수 있어, 같은 캐시는 하루에 한 번까지만 다시 시도한다."""
    import refresh_fundamentals as rf
    cache = rf.read_cache(ticker)
    latest = max((f["date"] for f in (filings or []) if f["form"] in PERIODIC_FORMS), default="")
    need = cache is None or bool(latest and ((cache.get("asOf") or {}).get("filed") or "") < latest)
    if need and cache is not None:
        try:
            age_h = (datetime.now(timezone.utc) - datetime.fromisoformat(cache["generatedAt"])).total_seconds() / 3600
        except (KeyError, TypeError, ValueError):
            age_h = 99
        need = age_h >= 20
    if need:
        try:
            return rf.refresh(ticker)
        except (SystemExit, Exception):  # noqa: BLE001 — 캐시 실패가 감시를 막지 않는다
            return cache
    return cache


# ── 공시 트리거 ──────────────────────────────────────────────────────────

def _http_json(url: str, ua: str, timeout: int = 20) -> dict | None:
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return json.loads(r.read().decode("utf-8"))
    except (urllib.error.URLError, urllib.error.HTTPError, TimeoutError, OSError, ValueError):
        return None


def cik_map() -> dict[str, str]:
    """티커 → 10자리 CIK. SEC 목록(1회) → 실패 시 data/sec-cik-map.json 폴백."""
    out: dict[str, str] = {}
    try:
        blob = json.loads(CIK_CACHE.read_text(encoding="utf-8"))
        for t, row in (blob.get("tickers") or {}).items():
            out[t.upper()] = str(row["cik"]).zfill(10)
    except (OSError, ValueError, KeyError):
        pass
    data = _http_json(SEC_TICKERS_URL, SEC_USER_AGENT)
    if isinstance(data, dict):
        for row in data.values():
            try:
                out[str(row["ticker"]).upper().replace(".", "-")] = str(row["cik_str"]).zfill(10)
            except (KeyError, TypeError):
                continue
    return out


def recent_filings(sub: dict) -> list[dict]:
    """submissions JSON → [{form, date, items, accession}] (최근 블록만)."""
    r = ((sub or {}).get("filings") or {}).get("recent") or {}
    forms, dates = r.get("form") or [], r.get("filingDate") or []
    items, accs = r.get("items") or [], r.get("accessionNumber") or []
    out = []
    for i, f in enumerate(forms):
        out.append({"form": f, "date": dates[i] if i < len(dates) else "",
                    "items": items[i] if i < len(items) else "", "accession": accs[i] if i < len(accs) else ""})
    return out


def filing_alerts(ticker: str, filings: list[dict], last_call_date: str, today: date) -> list[dict]:
    """마지막 콜 이후(당일 포함 X)이면서 최근 LOOKBACK_DAYS 일 안의 공시 → 경보."""
    floor = (today - timedelta(days=LOOKBACK_DAYS)).isoformat()
    after = max(last_call_date or "", floor)
    out: list[dict] = []
    for f in filings:
        d = f["date"]
        if not d or d <= after:
            continue
        form = f["form"]
        if form in PERIODIC_FORMS:
            out.append(_alert(ticker, "filing", "high", d, f"{form} 공시",
                              f"{d} 제출 — 논제 조건·래더 AND 조건 확인", "/thesis-tracker",
                              key=f["accession"] or d))
        elif form in ("8-K", "8-K/A"):
            for item in [s.strip() for s in (f["items"] or "").split(",") if s.strip()]:
                if item in ITEMS_8K:
                    sev, desc, skill = ITEMS_8K[item]
                    out.append(_alert(ticker, "8-K", sev, d, f"8-K {item} {desc}", f"{d} 제출", skill,
                                      key=f"{f['accession'] or d}:{item}"))
    return out


# ── 경보 모양·병합 ───────────────────────────────────────────────────────

def _alert(ticker: str, trigger: str, severity: str, since: str, title: str, detail: str, skill: str,
           key: str | None = None) -> dict:
    return {"id": f"{ticker}:{trigger}:{key or since}", "ticker": ticker, "trigger": trigger,
            "severity": severity, "since": since, "title": title, "detail": detail, "skill": skill}


def acknowledged(a: dict, last_call_date: str, last_news_date: str = "") -> bool:
    """사건 날짜 이후(당일 포함) 그 종목에 콜이 기록됐으면 사람이 이미 봤다.

    /news-pulse 는 판단이 아니라 콜을 남기지 않는다 — 그래서 '/news-pulse' 를 권한 경보는
    사건 이후 날짜의 뉴스펄스 보고서({T}-news-YYYYMMDD.md)가 있으면 처리된 것으로 본다.
    (2026-12-07: POWL 12-04 −7.8% 를 뉴스펄스로 처리했는데 '오늘 할 일'에 계속 남았다.)
    대시보드 lib/alerts.ts dropHandled 와 같은 규칙이다.
    """
    if last_call_date and last_call_date >= a["since"]:
        return True
    return a.get("skill") == "/news-pulse" and bool(last_news_date) and last_news_date >= a["since"]


_NEWS_RE = re.compile(r"^(?P<t>[A-Z0-9.\-]+)-news-(?P<d>\d{8})\.md$")


def last_news_dates(tickers) -> dict[str, str]:
    """티커 → 최신 뉴스펄스 보고서 날짜(YYYY-MM-DD). reports/{T}/{T}-news-YYYYMMDD.md 기준."""
    out: dict[str, str] = {}
    for t in tickers:
        d = REPO_ROOT / "reports" / t
        try:
            names = [p.name for p in d.iterdir()]
        except OSError:
            continue
        for n in names:
            m = _NEWS_RE.match(n)
            if m and m["t"].upper() == t.upper():
                iso = f"{m['d'][:4]}-{m['d'][4:6]}-{m['d'][6:]}"
                if iso > out.get(t, ""):
                    out[t] = iso
    return out


SEV_ORDER = {"high": 0, "mid": 1}


def merge_first_seen(alerts: list[dict], previous: dict | None, now_iso: str) -> list[dict]:
    prev = {a["id"]: a.get("firstSeen") for a in (previous or {}).get("alerts", []) if a.get("id")}
    for a in alerts:
        a["firstSeen"] = prev.get(a["id"]) or now_iso
        a["new"] = a["id"] not in prev
    return sorted(alerts, key=lambda a: (SEV_ORDER.get(a["severity"], 9), a["ticker"], a["trigger"]))


def read_snapshot() -> dict | None:
    try:
        return json.loads(ALERTS.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def write_snapshot(snap: dict) -> None:
    LIVE_DIR.mkdir(parents=True, exist_ok=True)
    tmp = ALERTS.with_suffix(".tmp")
    tmp.write_text(json.dumps(snap, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(ALERTS)


def stale(hours: float) -> bool:
    """다시 돌 때인가 — ① 스냅샷이 hours 보다 오래됐거나 ② 그 뒤 판단 기록부·확인 목록이 바뀌었을 때.
    ②가 없으면 스킬을 돌려 콜을 남겨도 다음 주기(최대 12시간)까지 경보가 남았다(2026-12-02 AOS·VRT)."""
    snap = read_snapshot()
    try:
        at = datetime.fromisoformat((snap or {})["generatedAt"])
    except (KeyError, TypeError, ValueError):
        return True
    for f in (LEDGER, ACKS):
        try:
            if datetime.fromtimestamp(f.stat().st_mtime, timezone.utc) > at:
                return True
        except OSError:
            pass
    return (datetime.now(timezone.utc) - at).total_seconds() / 3600 >= hours


def read_acks() -> set[str]:
    """대시보드 '확인'으로 지운 경보 id(data/_live/alert-acks.json · /api/alerts/ack 가 쓴다)."""
    try:
        v = json.loads(ACKS.read_text(encoding="utf-8"))
        return {x for x in v if isinstance(x, str)} if isinstance(v, list) else set()
    except (OSError, ValueError):
        return set()


# ── 실행 ────────────────────────────────────────────────────────────────

def run(today: date | None = None, refresh_fund: bool = True) -> dict:
    today = today or datetime.now(KST).date()
    calls = load_calls()
    held = {t.upper() for t in trade_positions(load_trades())}
    targets = watch_targets(calls, held, today)

    ciks = cik_map()
    alerts: list[dict] = []
    checks: list[dict] = []
    errors: list[str] = []
    last_close: str = ""
    for t, info in sorted(targets.items()):
        filings: list[dict] | None = None
        cik = ciks.get(t) or ciks.get(t.replace(".", "-"))
        if cik:
            sub = _http_json(SEC_SUBMISSIONS_URL.format(cik=cik), SEC_USER_AGENT)
            if sub:
                filings = recent_filings(sub)
                alerts += filing_alerts(t, filings, info["lastCallDate"], today)
            else:
                errors.append(f"{t}: SEC 공시 조회 실패")
        # CIK 가 없으면(해외 상장 등) 공시 트리거만 건너뛴다 — 오류가 아니다.
        fund = maybe_refresh_fundamentals(t, filings) if refresh_fund else None
        ra, rc_ = rule_alerts(t, info["live"], fund)
        alerts += ra
        checks += rc_
        closes = fetch_closes(t)
        if closes:
            last_close = max(last_close, closes[-1][0])
            alerts += price_alerts(t, closes, info["call"])
            alerts += pe_alerts(t, closes, fund)
        else:
            errors.append(f"{t}: 시세 조회 실패")

    acks = read_acks()
    news = last_news_dates(targets)
    alerts = [a for a in alerts
              if a["id"] not in acks
              and not acknowledged(a, targets[a["ticker"]]["lastCallDate"], news.get(a["ticker"], ""))]
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds")
    return {
        "generatedAt": now_iso,
        "asOfClose": last_close,
        "watched": sorted(targets),
        "alerts": merge_first_seen(alerts, read_snapshot(), now_iso),
        "checks": checks,  # 규칙 조건의 기계 판정 전부(경보 여부와 무관) — 대조·감사용
        "errors": errors,
    }


def describe(a: dict) -> str:
    icon = "🚨" if a["severity"] == "high" else "⚠️"
    skill = f" → {a['skill']}" if a["skill"] else ""
    return f"{icon} {a['ticker']} {a['title']}{skill}"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="살아있는 논제 종목의 가격·공시 경보 (TASK-198)")
    ap.add_argument("--dry-run", action="store_true", help="저장하지 않는다")
    ap.add_argument("--json", action="store_true", help="스냅샷 JSON 을 stdout 으로")
    args = ap.parse_args(argv)

    snap = run()
    if not args.dry_run:
        write_snapshot(snap)
    if args.json:
        print(json.dumps(snap, ensure_ascii=False, indent=2))
        return 0
    print(f"감시 {len(snap['watched'])}종목 · 기준 종가 {snap['asOfClose'] or '—'} · 경보 {len(snap['alerts'])}건"
          + (" (저장 안 함)" if args.dry_run else ""))
    for a in snap["alerts"]:
        print(f"  {describe(a)}  — {a['detail']}" + ("  [신규]" if a["new"] else ""))
    for e in snap["errors"]:
        print(f"  ✖ {e}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
