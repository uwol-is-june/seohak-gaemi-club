// 실시간 밸류에이션 (TASK-199) — 분모(EPS·FCF·주식수)는 SEC 캐시, 분자(주가)는 실시간.
//
// 분모 캐시는 tools/refresh_fundamentals.py 가 data/_live/fundamentals/{티커}.json 에 쓴다(공시가 나올 때만 갱신).
// 이 모듈은 그 값과 현재가로 **화면에 그릴 때만** 비율을 계산한다 — 저장하지 않는다.
// 🔴 판단 기록부의 박제값(priceAtCall·fairValue)과 섞지 않는다: 여기 숫자는 '지금' 값이고 채점에 쓰이지 않는다.
//
// 🔴 보고통화가 USD 가 아니면(SAP EUR·TSM TWD·NVO DKK) 가격 비율(PER·FCF yield·시총)을 내지 않는다 —
//    주가는 USD(ADR)라 나눗셈이 통화를 섞는다. 통화와 무관한 비율(마진·ROE·YoY)만 보여준다.

export interface FundamentalsCache {
  ticker: string;
  currency: string;
  generatedAt?: string;
  asOf: { end: string | null; filed: string | null; form: string | null; method?: string | null };
  ttm: Partial<Record<"revenue" | "operatingIncome" | "netIncome" | "epsDiluted" | "operatingCashFlow" | "capex" | "fcf", number | null>>;
  latestQ?: { end?: string; revenueYoyPct?: number | null; opMarginPct?: number | null };
  balance?: Partial<Record<"equity" | "cash" | "longTermDebt" | "netDebt", number | null>>;
  sharesDiluted?: number | null;
  ratios?: { opMarginTtmPct?: number | null; roePct?: number | null; fcfMarginPct?: number | null };
  peHistory?: { years: number; min: number; p25: number; median10: number; p75: number; max: number } | null;
}

export type PeZone = "below-min" | "low" | "mid" | "high" | "above-p75";

export interface LiveMetrics {
  /** 가격 비율을 낼 수 있는가(USD 보고 + 현재가 있음). */
  priced: boolean;
  pe: number | null; // 현재가 / TTM 희석 EPS (EPS ≤ 0 이면 null)
  fcfYieldPct: number | null; // TTM FCF / 시가총액
  marketCap: number | null; // 현재가 × 최근 분기 희석 주식수
  peZone: PeZone | null; // 10년 회계연도말 PER 분포 대비 위치
  revenueYoyPct: number | null;
  opMarginTtmPct: number | null;
  roePct: number | null;
  /** 순이익 > 영업이익 — 영업 외 이익(지분 평가이익 등)이 EPS 를 부풀려 PER 이 낮아 보인다(AMZN·GOOGL 2026). */
  epsInflated: boolean;
  /** PER 이력이 5년 미만이면 분포 위치를 내지 않는다(watch_metrics PE_MIN_YEARS 와 같다). */
  peHistoryShort: boolean;
  asOfEnd: string | null; // 분모 기준 분기말
  asOfFiled: string | null;
  asOfForm: string | null;
  currency: string;
}

export const PE_MIN_YEARS = 5;

const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

/** PER 이 10년 분포의 어디에 있나. 최저 미만·75분위 초과는 감시기(watch_metrics)도 경보로 낸다. */
export function peZone(pe: number | null, band: FundamentalsCache["peHistory"]): PeZone | null {
  if (pe == null || !band) return null;
  if (pe < band.min) return "below-min";
  if (pe > band.p75) return "above-p75";
  if (pe < band.p25) return "low";
  if (pe > band.median10) return "high";
  return "mid";
}

export function liveMetrics(f: FundamentalsCache | null | undefined, price: number | null): LiveMetrics | null {
  if (!f || !f.asOf?.end) return null;
  const usd = f.currency === "USD";
  const priced = usd && price != null && price > 0;
  const eps = num(f.ttm?.epsDiluted);
  const shares = num(f.sharesDiluted);
  const fcf = num(f.ttm?.fcf);
  const pe = priced && eps != null && eps > 0 ? (price as number) / eps : null;
  const marketCap = priced && shares != null && shares > 0 ? (price as number) * shares : null;
  const fcfYieldPct = marketCap != null && fcf != null ? (fcf / marketCap) * 100 : null;
  const ni = num(f.ttm?.netIncome);
  const oi = num(f.ttm?.operatingIncome);
  const epsInflated = ni != null && oi != null && oi > 0 && ni > oi;
  const peHistoryShort = !!f.peHistory && f.peHistory.years < PE_MIN_YEARS;
  return {
    priced,
    pe,
    fcfYieldPct,
    marketCap,
    peZone: peHistoryShort ? null : peZone(pe, f.peHistory ?? null),
    epsInflated,
    peHistoryShort,
    revenueYoyPct: num(f.latestQ?.revenueYoyPct),
    opMarginTtmPct: num(f.ratios?.opMarginTtmPct),
    roePct: num(f.ratios?.roePct),
    asOfEnd: f.asOf.end,
    asOfFiled: f.asOf.filed ?? null,
    asOfForm: f.asOf.form ?? null,
    currency: f.currency,
  };
}

export const PE_ZONE_LABEL: Record<PeZone, string> = {
  "below-min": "최저 아래",
  low: "하단",
  mid: "중앙",
  high: "중앙 위",
  "above-p75": "75분위 위",
};

/** 큰 금액 짧게 — $1.23T · $45.6B · $789M */
export function fmtCap(v: number | null): string {
  if (v == null) return "—";
  const a = Math.abs(v);
  if (a >= 1e12) return `$${(v / 1e12).toFixed(2)}T`;
  if (a >= 1e9) return `$${(v / 1e9).toFixed(1)}B`;
  return `$${(v / 1e6).toFixed(0)}M`;
}
