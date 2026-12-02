// 실시간 밸류에이션 계산 테스트 (TASK-199).  실행: node dashboard/lib/live-metrics.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { fmtCap, liveMetrics, peZone, type FundamentalsCache } from "./live-metrics.ts";

// AOS 2026-09-30 캐시값(stockanalysis 대조 일치: 매출 3,803M · EPS 3.58 · FCF 561.7M)
const AOS: FundamentalsCache = {
  ticker: "AOS",
  currency: "USD",
  asOf: { end: "2026-09-30", filed: "2026-10-29", form: "10-Q" },
  ttm: { revenue: 3_803_000_000, epsDiluted: 3.58, fcf: 561_700_000 },
  latestQ: { revenueYoyPct: -0.21 },
  sharesDiluted: 136_097_723,
  ratios: { opMarginTtmPct: 17.49, roePct: 27.13 },
  peHistory: { years: 10, min: 16.6, p25: 19.5, median10: 24.0, p75: 27.8, max: 37.9 },
};

test("PER·시총·FCF yield 는 현재가로 계산", () => {
  const m = liveMetrics(AOS, 65.13)!;
  assert.equal(m.pe?.toFixed(1), "18.2");
  assert.equal(fmtCap(m.marketCap), "$8.9B");
  assert.equal(m.fcfYieldPct?.toFixed(2), "6.34");
  assert.equal(m.peZone, "low");
  assert.equal(m.asOfEnd, "2026-09-30");
});

test("USD 가 아니면 가격 비율을 내지 않는다(통화 혼합 방지)", () => {
  const m = liveMetrics({ ...AOS, currency: "EUR" }, 205)!;
  assert.equal(m.priced, false);
  assert.equal(m.pe, null);
  assert.equal(m.marketCap, null);
  assert.equal(m.roePct, 27.13); // 통화 무관 비율은 남는다
});

test("적자(EPS ≤ 0)면 PER 없음 · 캐시 없음이면 null", () => {
  assert.equal(liveMetrics({ ...AOS, ttm: { epsDiluted: -1 } }, 50)!.pe, null);
  assert.equal(liveMetrics(null, 50), null);
  assert.equal(liveMetrics({ ...AOS, asOf: { end: null, filed: null, form: null } }, 50), null);
});

test("순이익 > 영업이익이면 EPS 부풀림 표시 · 이력 5년 미만이면 분포 위치 없음", () => {
  const g = liveMetrics({ ...AOS, ttm: { ...AOS.ttm, operatingIncome: 157e9, netIncome: 235.7e9 } }, 300)!;
  assert.equal(g.epsInflated, true);
  assert.equal(liveMetrics({ ...AOS, ttm: { ...AOS.ttm, operatingIncome: 690e6, netIncome: 494e6 } }, 65)!.epsInflated, false);
  const s = liveMetrics({ ...AOS, peHistory: { ...AOS.peHistory!, years: 4 } }, 65)!;
  assert.equal(s.peHistoryShort, true);
  assert.equal(s.peZone, null);
});

test("PER 분포 위치 경계", () => {
  const b = AOS.peHistory!;
  assert.equal(peZone(16, b), "below-min");
  assert.equal(peZone(28, b), "above-p75");
  assert.equal(peZone(24, b), "mid");
  assert.equal(peZone(25, b), "high");
  assert.equal(peZone(null, b), null);
});
