// 보유 종목 일괄 점검 테스트.
// 실행(Node 24+ 타입 스트리핑):  node dashboard/lib/holdings-review.test.ts
import { scoreCall, type RawCall, type ScoredCall } from "./calls.ts";
import { groupTheses } from "./thesis-groups.ts";
import { reviewHoldings } from "./holdings-review.ts";
import { emptyEarnings, type EarningsInfo } from "./earnings-day.ts";

const failures: string[] = [];
function check(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures.push(`[${name}] 기대 ${JSON.stringify(want)} ≠ 실제 ${JSON.stringify(got)}`);
  }
}

const NOW = new Date("2026-11-05T00:00:00Z");
const DAY = 86_400_000;

function call(over: Partial<RawCall> & { ticker: string; skill: string }, priceNow = 200): ScoredCall {
  const raw: RawCall = {
    id: `${over.ticker}-${over.date ?? "2026-10-30"}-${over.skill}`,
    date: "2026-10-30",
    call: "keep",
    priceAtCall: 200,
    target: { low: 250, high: 300, horizonMonths: 24 },
    ...over,
  };
  return scoreCall(raw, priceNow, NOW);
}
const hOf = (c: ScoredCall) => (typeof c.health === "number" ? c.health : null);
const earn = (ticker: string, over: Partial<EarningsInfo>): EarningsInfo => ({ ...emptyEarnings(ticker), ...over });
const thesisFile = (t: string) => ({ company: t, name: `${t}-thesis.md`, committedAt: "2026-10-01T00:00:00Z" });

// ── 판단 기록 없음 → 논제수립 ──────────────────────────────────────────
{
  const r = reviewHoldings({ heldTickers: ["aaa"], groups: [], files: [], earnings: {}, healthOf: hOf, now: NOW });
  check("기록 없음 → thesis-tracker", r[0].items[0]?.skill, "thesis-tracker");
  check("기록 없음 → 논제수립 명령", r[0].items[0]?.command, "/thesis-tracker AAA 논제수립");
  check("기록 없음 → danger", r[0].worst, "danger");
}
{
  // 논제 파일이 이미 있으면 '논제수립'이 아니라 일반 검토 명령이다.
  const r = reviewHoldings({ heldTickers: ["AAA"], groups: [], files: [thesisFile("AAA")], earnings: {}, healthOf: hOf, now: NOW });
  check("논제 파일 있음 → 검토 명령", r[0].items[0]?.command, "/thesis-tracker AAA");
}

// ── hold 만 살아 있음 → keep 콜 필요 ───────────────────────────────────
{
  const groups = groupTheses([call({ ticker: "BBB", skill: "thesis-tracker", call: "hold", target: { low: 150, high: 180, horizonMonths: 24 } })]);
  const r = reviewHoldings({ heldTickers: ["BBB"], groups, files: [thesisFile("BBB")], earnings: {}, healthOf: hOf, now: NOW });
  check("hold 만 → keep 콜 필요", r[0].items[0]?.reasons[0]?.includes("keep 콜이 없다"), true);
}

// ── 깨끗한 keep → 항목 없음 ──────────────────────────────────────────
{
  const groups = groupTheses([call({ ticker: "CCC", skill: "thesis-tracker", health: 8 })]);
  const r = reviewHoldings({ heldTickers: ["CCC"], groups, files: [thesisFile("CCC")], earnings: {}, healthOf: hOf, now: NOW });
  check("이상 없음", r[0].worst, null);
}

// ── 건강도 연속 저하 → 재평가 ─────────────────────────────────────────
{
  const groups = groupTheses([
    call({ ticker: "DDD", skill: "thesis-tracker", date: "2026-10-30", health: 3 }),
    call({ ticker: "DDD", skill: "thesis-tracker", date: "2026-08-01", health: 4 }),
  ]);
  const r = reviewHoldings({ heldTickers: ["DDD"], groups, files: [thesisFile("DDD")], earnings: {}, healthOf: hOf, now: NOW });
  check("건강도 저하 → 재평가", r[0].items[0]?.reasons.some((s) => s.startsWith("재평가 필요")), true);
}

// ── 실적: 발표 후 미점검 · 점검 완료 · 예정 ───────────────────────────
{
  const groups = groupTheses([call({ ticker: "EEE", skill: "thesis-tracker", health: 8 })]);
  const last = NOW.getTime() - 10 * DAY;
  const earnings = { EEE: earn("EEE", { lastDate: "2026-10-26", lastEpochMs: last }) };
  const r1 = reviewHoldings({ heldTickers: ["EEE"], groups, files: [thesisFile("EEE")], earnings, healthOf: hOf, now: NOW });
  check("실적 미점검 → earnings-team", r1[0].items[0]?.command, "/earnings-team EEE");

  const done = { company: "EEE", name: "EEE-earnings-2026Q3.md", committedAt: new Date(last + DAY).toISOString() };
  const r2 = reviewHoldings({ heldTickers: ["EEE"], groups, files: [thesisFile("EEE"), done], earnings, healthOf: hOf, now: NOW });
  check("실적 점검 완료 → 항목 없음", r2[0].worst, null);

  const soon = { EEE: earn("EEE", { date: "2026-11-08", epochMs: NOW.getTime() + 3 * DAY }) };
  const r3 = reviewHoldings({ heldTickers: ["EEE"], groups, files: [thesisFile("EEE")], earnings: soon, healthOf: hOf, now: NOW });
  check("실적 예정 → info", r3[0].worst, "info");
}

// ── 같은 스킬 사유는 한 명령으로 합친다 · 심각한 종목이 위 ─────────────────
{
  const groups = groupTheses([
    call({ ticker: "FFF", skill: "thesis-tracker", call: "hold", date: "2026-10-30", health: 3, target: { low: 150, high: 180, horizonMonths: 24 } }),
    call({ ticker: "FFF", skill: "thesis-tracker", call: "hold", date: "2026-08-01", health: 2, target: { low: 150, high: 180, horizonMonths: 24 } }),
    call({ ticker: "CCC", skill: "thesis-tracker", health: 8 }),
  ]);
  const r = reviewHoldings({ heldTickers: ["CCC", "FFF"], groups, files: [thesisFile("FFF"), thesisFile("CCC")], earnings: {}, healthOf: hOf, now: NOW });
  check("심각한 종목 먼저", r.map((x) => x.ticker), ["FFF", "CCC"]);
  check("thesis-tracker 한 번만", r[0].items.filter((i) => i.skill === "thesis-tracker").length, 1);
  check("사유 둘 합쳐짐", r[0].items[0]?.reasons.length, 2);
}

// ── 관찰 논제(미보유)도 점검한다 — 충돌 · 제외 후보 ─────────────────────
{
  const groups = groupTheses([
    call({ ticker: "WWW", skill: "thesis-tracker", call: "hold", date: "2026-11-01", target: { low: 150, high: 180, horizonMonths: 24 } }),
    call({ ticker: "WWW", skill: "investment-team", call: "buy", date: "2026-10-30", target: { low: 250, high: 300, horizonMonths: 24 } }),
    call({ ticker: "XXX", skill: "thesis-tracker", call: "avoid", date: "2026-11-01" }),
  ]);
  const r = reviewHoldings({ heldTickers: [], groups, files: [thesisFile("WWW")], earnings: {}, healthOf: hOf, now: NOW });
  check("관찰-충돌 대상", r.map((x) => [x.ticker, x.held]), [["WWW", false]]);
  check("관찰-충돌 스킬", r[0]?.items.map((i) => i.skill), ["thesis-tracker"]);
  check("관찰-충돌 사유", r[0]?.items[0]?.reasons.some((x) => x.startsWith("논제 충돌")), true);
  check("관찰-keep 요구 안 함", r[0]?.items[0]?.reasons.some((x) => x.includes("keep 콜이 없다")), false);
}
{
  const groups = groupTheses([
    call({ ticker: "HHH", skill: "thesis-tracker", call: "hold", date: "2026-11-01", health: 3, target: { low: 150, high: 180, horizonMonths: 24 } }),
    call({ ticker: "HHH", skill: "thesis-tracker", call: "hold", date: "2026-08-01", health: 4, target: { low: 150, high: 180, horizonMonths: 24 } }),
    call({ ticker: "KKK", skill: "thesis-tracker", call: "keep", date: "2026-11-01", health: 8 }),
  ]);
  const r = reviewHoldings({ heldTickers: ["KKK"], groups, files: [thesisFile("HHH"), thesisFile("KKK")], earnings: {}, healthOf: hOf, now: NOW });
  check("보유 먼저 정렬", r.map((x) => x.ticker), ["KKK", "HHH"]);
  check("관찰-제외 후보", r[1]?.items[0]?.reasons.some((x) => x.startsWith("제외 후보")), true);
}

if (failures.length > 0) {
  console.error(`❌ 보유 점검 실패 (${failures.length}건):`);
  for (const f of failures) console.error("  - " + f);
  process.exit(1);
}
console.log("✅ 보유 종목 일괄 점검 통과");
