// 종목별 '살아있는 논제' 묶기 + 논제 간 충돌 판정 (TASK-97).
//
// 지금까지 트랙레코드는 종목당 **최신 콜 1건**만 남기고 나머지를 이력으로 접었다.
// 그러면 보고서가 여러 개 나와도 화면에는 하나만 살아 있어서, 서로 다른 보고서가
// 서로 다른 진입 계획을 말하고 있다는 사실 자체가 보이지 않는다.
// (실제로 NVDA 는 investment-team 과 thesis-tracker 의 논제가 동시에 살아 있다.)
//
// 여기서는 **스킬 하나당 최신 1건**을 살아있는 논제로 보고, 그것들을 나란히 세운 뒤
// 서로 어긋나는지를 판정한다. 같은 스킬의 더 최신 콜은 앞선 판단을 '갱신'한 것이므로
// 충돌이 아니라 이력이다 — 충돌은 **서로 다른 출처끼리**만 성립한다.
//
// 🔴 **대체 규칙 (TASK-170)**: 다른 스킬이라도 종목의 최신 판단보다 {@link SUPERSEDE_DAYS}일 넘게
// 앞선 콜은 '살아있는 논제'가 아니라 이력이다. 스킬별 최신 1건을 무기한 살려 두면
// 새 판단을 내려도 옛 결론이 화면에 계속 남는다(2026-10-02 실측: ADBE 9/30 avoid 옆에
// 9/10 earnings-team keep 이, QLYS 9/23 재산출 밴드 옆에 7/31 investment-team 밴드가 남아 있었다).
// 충돌은 **비슷한 시점에 서로 다른 출처가 다른 말을 할 때**만 의미가 있다.

// node 로 직접 돌리는 테스트가 있어 값 import 는 확장자를 붙인다(lib/*.test.ts 규약).
import type { ScoredCall, CallType } from "./calls";
import { nextOpenTranchePrice, parseTranches, pricedTranches, topTranchePrice } from "./tranche.ts";
import { sellTrigger } from "./redline.ts";

/** 종목의 최신 판단보다 이 일수를 넘게 앞선 다른 스킬의 콜은 대체된 것으로 본다(TASK-170). */
export const SUPERSEDE_DAYS = 7;

/** 최상단 차수 가격이 이만큼 벌어지면 "어디부터 사기 시작하는가"가 다른 것으로 본다(%). */
const TOP_PRICE_GAP_PCT = 15;

export interface ThesisGroup {
  ticker: string;
  /** 살아있는 논제(스킬별 최신 1건). 최신순. */
  active: ScoredCall[];
  /** 갱신·종료된 나머지 콜 전부. 펼침 이력용. */
  history: ScoredCall[];
  /** 살아있는 논제가 여럿이고 서로 어긋날 때, 무엇이 갈리는지. 아니면 null. */
  conflict: { reasons: string[] } | null;
  /** 판단을 다시 내려야 하는 논제(= 그 스킬을 다시 돌려야 한다). 없으면 빈 배열. */
  refresh: RefreshFlag[];
  /** 살아있는 논제가 없어 최신 1건으로 폴백한 경우(채점이 끝난 종목). */
  resolvedOnly: boolean;
}

// 콜은 '포지션'이 아니라 예측이라, 세 갈래로 갈린다:
//   bull  buy/keep — 지금 사거나 계속 들고 간다
//   bear  avoid    — 피한다
//   wait  hold     — 아직 사지 않고 진입가로 내려오길 기다린다
// keep 과 hold 는 특히 정반대를 예측한다(전자는 하락 없음이 적중, 후자는 하락이 적중).
type Stance = "bull" | "bear" | "wait";
const STANCE: Record<CallType, Stance> = { buy: "bull", keep: "bull", avoid: "bear", hold: "wait" };
// 방향(충돌 판정 단위)은 buy·keep 을 한 묶음으로 보지만, **표시는 콜별로** 한다 —
// "매수·보유" 한 라벨로 묶으면 보유 유지(keep)가 매수 권고처럼 읽힌다(2026-10-29 GOOGL).
const CALL_LABEL: Record<CallType, string> = { buy: "매수", keep: "보유", hold: "관망", avoid: "회피" };

/** 아직 결론이 안 난 콜인가. 시세를 못 받아온 unknown 도 '살아있다'로 본다(네트워크 문제로 논제가 사라지면 안 된다). */
function isLive(c: ScoredCall): boolean {
  return c.status === "진행중" || c.status === "unknown";
}

/**
 * 이 논제가 말하는 '첫 집행 지점' — 최상단 차수 가격, 없으면 **진입 밴드** 상단.
 *
 * 🔴 밴드 폴백은 `hold` 에만 쓴다(TASK-114). hold 의 밴드는 '내려오길 기다리는 진입가'라
 * 집행 지점과 같은 축이지만, buy·keep 의 밴드는 **올라가야 할 목표가**라 축이 정반대다.
 * 가르지 않으면 같은 종목의 목표가와 증액 차수를 맞대고 "진입 시작가가 33% 벌어진다"는
 * 허위 충돌이 뜬다(실측: ADBE earnings-team $308(목표) vs thesis-tracker $231(증액 1차)).
 * 래더가 없는 buy·keep 논제는 **집행 지점을 모르는 것**이 맞다 — null 이 정답이다.
 */
export function entryTopPrice(c: ScoredCall): number | null {
  const top = topTranchePrice(parseTranches(c.target?.tranches));
  if (top != null) return top;
  if (c.call !== "hold") return null;
  return typeof c.target?.high === "number" ? c.target.high : null;
}

/** 종목 하나의 '다음 매수가' — 접힌 줄의 '매수까지' 표시와 '매수까지 가까운 순' 정렬이 함께 쓴다. */
export interface GroupGoal {
  /** entry = 미보유 첫 진입(관망 래더) · add = 보유 중 추가 매수(증액 래더). */
  kind: "entry" | "add";
  price: number;
  /** 이 매수가를 낸 논제(스킬). */
  skill: string;
  /** 그 논제의 추격 금지선. 없으면 null. */
  chaseLine: number | null;
  /** 현재가가 추격 금지선 위 — 어떤 차수도 활성이 아니다. 화면은 '도달' 대신 '추격 금지'를 띄운다. */
  blocked: boolean;
}

/**
 * 종목 단위 다음 매수가 (TASK-146 · TASK-163).
 *
 * 🔴 기준가는 **대표 논제(lead)의 방향**이 정하고, 값은 그 방향의 살아있는 논제 중
 * **래더를 가진 가장 최근 논제 하나**에서 가져온다(2026-10-29). 예전엔 같은 방향 논제 전체의
 * 최상단 max 를 썼는데, 그러면 새 판단이 래더를 내려도 7일 창 안의 옛 래더가 계속 이겼다
 * (GOOGL: 10/23 thesis-tracker 1차 $330 이 10/29 investment-team 2차 $291 을 덮어 '도달'이 떴다).
 *
 * - hold      → 진입 래더 최상단(없으면 밴드 상단) · entry
 * - buy/keep  → 증액 래더에서 **아직 안 산** 최상단 차수 · add. 래더가 없으면 **null** — 모르는 것이 맞다.
 * - avoid     → null
 *
 * 🔴 '집행 완료' 차수는 다음 매수가가 아니다 — 이미 산 가격 아래로 내려오면 "도달"이 떠
 * 보유 유지 판단이 매수 신호처럼 보였다. 전부 집행됐으면 null.
 * 🔴 현재가가 그 논제의 추격 금지선 위면 `blocked` — 보유 종목도 예외가 아니다(증액은 매수다).
 *
 * 🔴 예전엔 래더 없는 buy/keep 에서 목표 상단(올라가야 할 가격)으로 폴백해 '집행가' 칸에 띄웠다.
 * 같은 칸에 방향이 반대인 숫자가 섞여 "안 샀는데 집행가가 있다"는 혼동을 만들었다 — 목표가는
 * 이제 {@link groupTarget} 이 따로 맡는다(TASK-163).
 */
export function groupGoal(g: { active: ScoredCall[]; history: ScoredCall[] }): GroupGoal | null {
  const lead = g.active[0] ?? g.history[0];
  if (!lead) return null;
  const isEntry = lead.call === "hold";
  if (!isEntry && lead.call !== "buy" && lead.call !== "keep") return null;
  // active 는 최신순 — 같은 방향에서 래더(또는 hold 밴드)를 가진 첫 논제가 정한다.
  for (const c of g.active) {
    if (isEntry ? c.call !== "hold" : c.call !== "buy" && c.call !== "keep") continue;
    const tranches = parseTranches(c.target?.tranches);
    const hasLadder = pricedTranches(tranches).length > 0;
    if (!hasLadder && !(isEntry && typeof c.target?.high === "number")) continue;
    const price = hasLadder ? nextOpenTranchePrice(tranches) : (c.target?.high as number);
    if (price == null) return null; // 래더 전부 집행 — 옛 논제로 내려가지 않는다
    const line = c.target?.noChaseAbove;
    const chaseLine = typeof line === "number" ? line : null;
    const now = c.priceNow;
    return {
      kind: isEntry ? "entry" : "add",
      price,
      skill: c.skill,
      chaseLine,
      blocked: chaseLine != null && now != null && now > chaseLine,
    };
  }
  return null;
}

/**
 * 종목 단위 목표가 (TASK-163) — '목표가' 칸.
 *
 * 1순위: 살아있는 논제 중 가장 최근에 적힌 **내재가치**(`target.fairValue`, TASK-164).
 * 2순위: 대표 논제가 buy/keep 이면 `target.high`(도달 목표가).
 * 🔴 hold 의 `target.low/high` 는 **진입 밴드**라 목표가로 쓰지 않는다 — 내재가치가 기록되기
 * 전까지 관망 종목의 목표가 칸은 비는 것이 맞다(원장에 없는 숫자를 화면이 지어내지 않는다).
 */
export function groupTarget(
  g: { active: ScoredCall[]; history: ScoredCall[] },
): { price: number; source: "fairValue" | "targetHigh"; date: string; ext?: { price: number; source: string; note?: string } } | null {
  for (const c of g.active) {
    const fv = c.target?.fairValue;
    if (typeof fv === "number" && fv > 0) {
      // 같은 콜에 기록된 외부 적정가를 함께 싣는다(TASK-175) — 다른 콜의 값과 섞으면 시점이 어긋난다.
      const ext = c.target?.extFairValue;
      const note = c.target?.extGapNote;
      return {
        price: fv,
        source: "fairValue",
        date: c.date,
        ...(typeof ext === "number" && ext > 0 ? { ext: { price: ext, source: c.target?.extSource ?? "external", ...(note ? { note } : {}) } } : {}),
      };
    }
  }
  const lead = g.active[0] ?? g.history[0];
  if (lead && (lead.call === "buy" || lead.call === "keep")) {
    const hi = lead.target?.high;
    if (typeof hi === "number" && hi > 0) return { price: hi, source: "targetHigh", date: lead.date };
  }
  return null;
}

/**
 * '매수까지 가까운 순' 정렬 키 — 현재가에서 다음 매수가까지의 상대 거리(절대값).
 * 다음 매수가가 없거나 추격 금지선 위(살 수 없음)면 ∞ 로 뒤에 보낸다.
 */
export function goalGapKey(g: { active: ScoredCall[]; history: ScoredCall[] }): number {
  const goal = groupGoal(g);
  const lead = g.active[0] ?? g.history[0];
  const now = lead?.priceNow;
  if (!goal || goal.blocked || now == null || now <= 0) return Number.POSITIVE_INFINITY;
  return Math.abs((goal.price - now) / now);
}

function bandOf(c: ScoredCall): [number, number] | null {
  const lo = c.target?.low;
  const hi = c.target?.high;
  return typeof lo === "number" && typeof hi === "number" ? [Math.min(lo, hi), Math.max(lo, hi)] : null;
}

function fmt(n: number): string {
  return `$${n.toFixed(n < 10 ? 2 : 0)}`;
}

/**
 * 살아있는 논제들이 서로 어긋나는지. 어긋나는 이유를 사람이 읽을 수 있게 돌려준다.
 * 규칙 셋 — 하나라도 걸리면 충돌:
 *   1) 방향이 다르다 (매수·보유 / 회피 / 관망은 서로 다른 행동을 요구한다)
 *   2) 목표·진입 밴드가 겹치지 않는다 (같은 가격대를 말하고 있지 않다)
 *   3) 첫 집행 지점이 15% 넘게 벌어진다 (같은 방향이어도 '언제 사냐'가 다르다)
 */
export function detectConflict(active: ScoredCall[]): { reasons: string[] } | null {
  if (active.length < 2) return null;
  const reasons: string[] = [];

  // 1) 방향
  const stances = new Map<Stance, ScoredCall[]>();
  for (const c of active) {
    const s = STANCE[c.call];
    stances.set(s, [...(stances.get(s) ?? []), c]);
  }
  if (stances.size > 1) {
    const parts = Array.from(stances.values()).map((cs) => {
      const labels = Array.from(new Set(cs.map((c) => CALL_LABEL[c.call]))).join("·");
      return `${labels}(${cs.map((c) => c.skill).join(", ")})`;
    });
    reasons.push(`판단 방향이 갈린다 — ${parts.join(" vs ")}`);
  }

  // 2) 밴드 미교차 — 밴드가 있는 논제끼리만 비교한다.
  const banded = active.filter((c) => bandOf(c) != null);
  for (let i = 0; i < banded.length; i++) {
    for (let j = i + 1; j < banded.length; j++) {
      const a = bandOf(banded[i])!;
      const b = bandOf(banded[j])!;
      if (a[1] < b[0] || b[1] < a[0]) {
        reasons.push(
          `가격대가 겹치지 않는다 — ${banded[i].skill} ${fmt(a[0])}~${fmt(a[1])} vs ${banded[j].skill} ${fmt(b[0])}~${fmt(b[1])}`
        );
      }
    }
  }

  // 3) 첫 집행 지점 간격
  const tops = active
    .map((c) => ({ skill: c.skill, top: entryTopPrice(c) }))
    .filter((x): x is { skill: string; top: number } => x.top != null);
  if (tops.length >= 2) {
    const lo = tops.reduce((m, x) => (x.top < m.top ? x : m));
    const hi = tops.reduce((m, x) => (x.top > m.top ? x : m));
    const gap = lo.top !== 0 ? ((hi.top - lo.top) / lo.top) * 100 : 0;
    if (gap > TOP_PRICE_GAP_PCT) {
      reasons.push(
        `진입 시작가가 ${gap.toFixed(0)}% 벌어진다 — ${hi.skill} ${fmt(hi.top)} vs ${lo.skill} ${fmt(lo.top)}`
      );
    }
  }

  return reasons.length > 0 ? { reasons } : null;
}

/** 이 논제(스킬)는 다시 판단해야 한다 — 어느 스킬을 왜 돌려야 하는지. */
export interface RefreshFlag {
  /** 다시 돌려야 할 스킬(= 그 결론을 낸 보고서의 출처). */
  skill: string;
  /** 그 스킬이 마지막으로 판단한 날. */
  date: string;
  /** 갱신이 필요한 이유. 사람이 그대로 읽는다. */
  reasons: string[];
}

/** 논제 재검토 주기(일). 분기 검토를 안 거친 논제는 사실관계가 한 번은 바뀌었다고 본다. */
const REVIEW_CYCLE_DAYS = 90;

/** 이 기간 안에 기록된 콜의 밴드는 '재산출 직후'로 보고 이탈 판정에서 제외한다. */
const FRESH_BAND_DAYS = 30;

function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Number.isFinite(ms) ? Math.round(ms / 86400000) : 0;
}

/**
 * 살아있는 논제 중 **다시 판단해야 하는 것**. 충돌 배너가 "무엇이 갈리는지"를 말한다면
 * 이건 "그래서 어느 스킬을 돌려야 하는지"를 말한다 — 충돌을 봐도 다음 행동을 모르면 소용없다.
 *
 * 실제로 다시 판단할 근거가 있을 때만 띄운다:
 *   - 분기 검토(90일) 경과 · 밴드 이탈 · 원장 밴드 ≠ 래더 1차 · 외부 적정가 이탈
 *   ✖ "충돌 중 더 최신 판단이 있는 옛 논제"는 사유가 아니다(2026-10-02 폐지 — 아래 주석 참조).
 */
/**
 * 밴드 이탈 판정 — skills/quality-tier.md 2.5단계 · thesis-tracker B4.5 (2026-09-23 개정).
 *
 * 관망(`hold`) 중인데 주가가 진입 밴드 상단에서 **그 종목의 요구 MOS보다 더** 멀어졌으면,
 * 틀린 쪽은 시장이 아니라 우리 내재가치 계산일 가능성이 높다 — 재산출을 강제한다.
 *
 * 기준이 요구 MOS인 이유: `이탈률 > MOS ⟺ 현재가 > 내재가치 × (1 − MOS²)`,
 * 즉 "시장이 내 내재가치보다 비싸게 매기고 있다"를 티어별로 자동 보정해 잡아낸다.
 * 종전의 +20% 고정 기준은 T1(요구 15%)을 놓치고 T3(요구 35%)를 과잉 발동시켰다.
 *
 * 실측(2026-09-23 관망 8종목): 체결확률 25% 기준과 **8건 중 7건 일치**.
 * 불일치 1건(TSM)은 이 기준이 더 엄격한 쪽이라 보수적으로 잡힌다.
 *
 * 🔴 **신선도 가드**: 최근 {@link FRESH_BAND_DAYS}일 안에 기록된 콜은 보지 않는다.
 * 재산출의 결론이 "밴드는 그대로 두고 촉매를 기다린다"(catalyst-wait)인 경우가 실제로 있고,
 * 그때 밴드는 여전히 주가에서 멀다 — 가드가 없으면 **방금 끝낸 검토를 즉시 다시 요구**한다
 * (2026-09-23 QLYS 재산출 직후 경과 0일에 재지목되어 발견). 그 이후의 이탈만 '드리프트'다.
 */
export function bandDrift(
  c: ScoredCall
): { driftPct: number; requiredMosPct: number; mosFromTier: boolean } | null {
  if (c.call !== "hold") return null;
  if (c.elapsedDays < FRESH_BAND_DAYS) return null;
  const high = c.target?.high;
  if (c.priceNow == null || typeof high !== "number" || high <= 0) return null;
  // 원장에 요구 MOS 가 없으면 **티어 상한**으로 폴백한다(CLAUDE.md "없으면 티어 상한 T1 10%·
  // T2 20%·T3 40%" — 2026-10-02 보정, TASK-177) — TASK-148. 예전엔 null 을 돌려 MOS 를 안 적은 콜은 판정 대상에서 조용히 빠졌다.
  const recorded = typeof c.requiredMosPct === "number" && Number.isFinite(c.requiredMosPct);
  const mos = recorded ? (c.requiredMosPct as number) : c.tier ? TIER_MAX_MOS[c.tier] : null;
  if (mos == null) return null;
  const driftPct = (c.priceNow / high - 1) * 100;
  return driftPct > mos ? { driftPct, requiredMosPct: mos, mosFromTier: !recorded } : null;
}

/**
 * 티어별 요구 MOS 상한(%) — skills/quality-tier.md. tools/record_call.py TIER_MOS_RANGE 의 상단과 같다.
 * 2026-10-02 보정(TASK-177): T1 15→10 · T2 30→20 · T3 40 유지.
 */
const TIER_MAX_MOS: Record<"T1" | "T2" | "T3", number> = { T1: 10, T2: 20, T3: 40 };

/** 외부 적정가 대비 허용 범위 — tools/external_value.py · record_call.py 게이트 5 와 같은 경계. */
const EXT_GAP_LOW = 0.75;
const EXT_GAP_HIGH = 1.25;

/**
 * 외부 적정가 이탈 (TASK-175) — 우리 내재가치가 모닝스타(또는 애널 목표가 현가)의 75~125% 밖이면
 * 해명이 필요하다. 2026-10-02 진단에서 IV 가 외부의 61~66%까지 벌어진 종목(SAP·TSM)이 있었는데
 * 기록에 외부 기준이 없어 아무도 보지 못했다. 이탈 자체는 오류가 아니다 — 해명 없는 이탈이 오류다.
 * `explained` 는 콜에 해명(`target.extGapNote`)이 기록됐는지다(TASK-193) — 해명된 이탈은 갱신 사유가 아니다.
 */
export function externalGap(
  c: ScoredCall
): { ratio: number; ext: number; source: string; side: "conservative" | "optimistic"; explained: boolean } | null {
  const iv = c.target?.fairValue;
  const ext = c.target?.extFairValue;
  if (typeof iv !== "number" || typeof ext !== "number" || iv <= 0 || ext <= 0) return null;
  const ratio = iv / ext;
  if (ratio >= EXT_GAP_LOW && ratio <= EXT_GAP_HIGH) return null;
  const explained = typeof c.target?.extGapNote === "string" && c.target.extGapNote.trim() !== "";
  return { ratio, ext, source: c.target?.extSource ?? "external", side: ratio < EXT_GAP_LOW ? "conservative" : "optimistic", explained };
}

/**
 * `target.high` 와 래더 1차 가격이 어긋나는가 — tools/record_call.py 게이트 4 와 같은 규칙(0.5% 초과).
 *
 * 대시보드는 target.high 로 채점·이탈 판정을 하고 사람은 1차를 읽는다. 둘이 다르면 같은 종목이
 * 화면과 문서에서 정반대로 보인다(AXP: 원장 $250 → 🔴 재산출 강제 / 래더 1차 $280 → ✅).
 * 🔴 hold 만 본다 — keep/buy 의 target 은 **도달 목표가**라 증액 래더와 다른 게 정상이다(CLAUDE.md).
 */
export function highLadderMismatch(c: ScoredCall): { high: number; first: number } | null {
  if (c.call !== "hold") return null;
  const high = c.target?.high;
  const first = pricedTranches(parseTranches(c.target?.tranches))[0]?.price;
  if (typeof high !== "number" || first == null) return null;
  return Math.abs(first - high) > 0.005 * Math.max(first, high) ? { high, first } : null;
}

export function detectRefresh(active: ScoredCall[]): RefreshFlag[] {
  if (active.length === 0) return [];

  const flags: RefreshFlag[] = [];
  for (const c of active) {
    const reasons: string[] = [];
    // 🔴 "충돌 중 뒤처진 논제 → 그 스킬 재실행"은 2026-10-02 폐지했다. 더 최신 판단이 이미 있으면
    //    그게 답이고, 옛 스킬을 다시 돌리면 새 기준으로 같은 결론을 확인할 뿐이다(실측: LLY
    //    investment-team 09-30 이 thesis-tracker 10-02 재산정 옆에서 '2일 뒤처짐 → 재실행'을 요구했다
    //    — /investment-team 5~10M 토큰짜리 헛일). 옛 판단은 그 종목의 다음 판단이 7일 넘게 뒤에 오면 이력으로 내려간다.
    //    충돌 배너(무엇이 갈리는지)는 그대로 둔다 — 여기서 없앤 건 '재실행하라'는 처방뿐이다.
    if (c.elapsedDays > REVIEW_CYCLE_DAYS) {
      reasons.push(`분기 검토(${REVIEW_CYCLE_DAYS}일) 경과 — ${c.elapsedDays}일째`);
    }
    // 밴드 상단이 래더 1차와 다르면 이탈률 자체가 틀린 숫자다 — 이탈 판정보다 이 교정이 먼저다.
    const mismatch = highLadderMismatch(c);
    if (mismatch != null) {
      reasons.push(
        `원장 밴드 상단 ${fmt(mismatch.high)} ≠ 래더 1차 ${fmt(mismatch.first)} — 같은 숫자로 재기록`
      );
    } else {
      const drift = bandDrift(c);
      if (drift != null) {
        const mosLabel = drift.mosFromTier
          ? `티어 상한 ${drift.requiredMosPct}%(요구 MOS 미기록)`
          : `요구 MOS ${drift.requiredMosPct}%`;
        reasons.push(`밴드 이탈 +${drift.driftPct.toFixed(1)}% > ${mosLabel} — 재산출 강제`);
      }
    }
    // 🔴 해명이 기록된 이탈은 띄우지 않는다(TASK-193) — 다시 돌려도 정직한 IV 는 같은 자리에 나오고,
    //    외부 값에 맞추려 가정을 역산하는 건 금지다. 띄우면 '재실행'이 아니라 '추격'을 요구하게 된다.
    const gap = externalGap(c);
    if (gap != null && !gap.explained) {
      const src = gap.source === "morningstar" ? "모닝스타" : gap.source === "analystPV" ? "애널 목표가 현가" : gap.source;
      reasons.push(
        `내재가치가 ${src} ${fmt(gap.ext)} 의 ${(gap.ratio * 100).toFixed(0)}% — ${gap.side === "conservative" ? "보수" : "낙관"} 이탈, 논제에 해명 필요`
      );
    }
    if (reasons.length > 0) flags.push({ skill: c.skill, date: c.date, reasons });
  }
  return flags;
}

/**
 * 콜 원장(최신순 정렬 전제) → 종목별 논제 묶음.
 * 정렬은 /api/calls 가 이미 date·recordedAt 최신순으로 해서 준다.
 */
/**
 * 추격 금지선 초과 — 살아있는 논제 중 현재가가 `target.noChaseAbove` 를 넘은 것들.
 *
 * 이 선을 넘으면 어떤 차수도 활성화되지 않는다(가격이 닿아도 사지 않는다).
 * 카드의 노란 점과 '추격 금지' 탭이 **같은 판정**을 쓰도록 여기 하나로 둔다.
 * 🔴 보유 여부는 여기서 보지 않는다 — 보유 종목이면 넘어도 '보유 종목'에 남는 건 화면의 몫이다.
 */
export function chaseBreaches(g: { active: ScoredCall[] }): { skill: string; line: number; priceNow: number }[] {
  const priceNow = g.active[0]?.priceNow;
  if (priceNow == null) return [];
  return g.active
    .map((c) => ({ skill: c.skill, line: c.target?.noChaseAbove, priceNow }))
    .filter((x): x is { skill: string; line: number; priceNow: number } => typeof x.line === "number" && priceNow > x.line);
}

/**
 * 제외 논제 (TASK-192) — 살아있는 판단이 **전부 회피(avoid)** 인 종목.
 *
 * 관찰 종목을 검토 대상에서 뺄 때는 목록에서 지우지 않고 avoid 콜을 남긴다(판단 기록부는
 * append-only · 뺀 판단도 채점 대상). 그래서 '제외'는 별도 플래그가 아니라 avoid 콜에서 읽는다.
 * 다른 출처가 7일 안에 hold·buy 를 말하고 있으면 제외가 아니라 충돌이다 — 그건 충돌 배너가 맡는다.
 * 🔴 보유 여부는 여기서 보지 않는다 — 보유 종목은 avoid 여도 '보유 종목'에 남는 건 화면의 몫이다
 *    (보유 종목은 숨기지 않는다 · CLAUDE.md '관찰 논제 제외 규칙').
 */
export function isExcluded(g: { active: ScoredCall[] }): boolean {
  return g.active.length > 0 && g.active.every((c) => c.call === "avoid");
}

/** 이 건강도 이하가 연속되면 제외 후보(관찰) · 재평가 필요(보유)다(TASK-192). */
export const LOW_HEALTH_MAX = 4;
/** 몇 번 연속인가 — 한 번은 일시적일 수 있어 한 분기 유예를 준다. */
export const LOW_HEALTH_STREAK = 2;

/**
 * 건강도 저하 연속 (TASK-192) — 최근 {@link LOW_HEALTH_STREAK}번의 **검토 날짜**가 전부
 * 건강도 {@link LOW_HEALTH_MAX} 이하인가.
 *
 * 🔴 횟수는 콜 수가 아니라 **날짜** 단위로 센다. 같은 날 /investment-team 과 /thesis-tracker 를
 * 함께 돌리면 콜이 두 줄 쌓이는데(2026-10-02 NOC), 그걸 '2회 연속'으로 세면 유예가 사라진다.
 * 같은 날의 값은 가장 늦게 기록된 콜을 쓴다. 건강도를 안 적은 콜은 건너뛴다(모르는 것은 세지 않는다).
 * 회피(avoid) 콜은 건강도를 잴 논제가 없으므로 보지 않는다.
 *
 * healthOf 는 화면의 건강도 규칙(숫자 필드 우선 · 옛 콜은 텍스트 폴백)을 그대로 받기 위한 주입점이다.
 */
export function lowHealthStreak(
  g: { active: ScoredCall[]; history: ScoredCall[] },
  healthOf: (c: ScoredCall) => number | null,
): { values: { date: string; health: number }[] } | null {
  const byDate = new Map<string, { health: number; at: string }>();
  for (const c of [...g.active, ...g.history]) {
    if (c.call === "avoid") continue;
    const h = healthOf(c);
    if (h == null) continue;
    const at = c.recordedAt ?? "";
    const prev = byDate.get(c.date);
    if (!prev || at > prev.at) byDate.set(c.date, { health: h, at });
  }
  const recent = Array.from(byDate.entries())
    .sort((a, b) => (a[0] < b[0] ? 1 : a[0] > b[0] ? -1 : 0))
    .slice(0, LOW_HEALTH_STREAK)
    .map(([date, v]) => ({ date, health: v.health }));
  if (recent.length < LOW_HEALTH_STREAK) return null;
  return recent.every((v) => v.health <= LOW_HEALTH_MAX) ? { values: recent } : null;
}

/** 보유 종목 처방에서 '약해졌다'로 보는 건강도 상한(2026-11-24). 제외 규칙(LOW_HEALTH_MAX=4)보다 한 단계 이르다. */
export const WEAK_HEALTH_MAX = 5;

export type HoldingAction = "sell" | "trim" | "freeze" | "hold" | "review";

/**
 * 보유 종목 처방 — 건강도와 **주가 vs 내재가치**를 함께 본다(2026-11-24).
 *
 * 같은 건강도 5라도 주가가 아직 가치 위면 더 빠질 여지만 남았고(감량), 이미 가치 아래로
 * 빠졌으면 시장이 약화분 이상을 반영했다(바닥 투매 금지 → 증액만 중단). 건강도 하나로
 * 팔면 그 둘을 구분하지 못한다. 레드라인·회피 판단은 가격과 무관하게 매도다.
 *
 *  - 회피(avoid) 판단이 살아있음 · 레드라인 근거가 미충족 → sell
 *  - 건강도 ≤ WEAK_HEALTH_MAX · 현재가 ≥ 내재가치 → trim
 *  - 건강도 ≤ WEAK_HEALTH_MAX · 현재가 < 내재가치 → freeze
 *  - 건강도 ≥ 6 → hold
 *  - 건강도 또는 (약화 시) 내재가치가 없음 → review (판정 불가 — 지어내지 않는다)
 *
 * 🔴 미보유면 null — 관찰 논제의 같은 개념은 '제외'(isExcluded)다.
 * 내재가치는 fairValue 만 쓴다. buy/keep 의 도달 목표가(target.high)는 오늘 가치가 아니다.
 */
export function holdingAction(
  g: { active: ScoredCall[]; history: ScoredCall[] },
  held: boolean,
  health: number | null,
): { action: HoldingAction; why: string } | null {
  if (!held) return null;
  const lead = g.active[0] ?? g.history[0];
  if (!lead) return null;
  if (lead.call === "avoid") return { action: "sell", why: `최신 판단이 회피(avoid) — ${lead.skill} ${lead.date}` };
  // 레드라인 판별은 redline.ts — 'RL' 표기와 "…발동 | 미정" 처럼 상태를 잘못 적은 줄도 잡는다(2026-11-24 NVDA).
  const fired = g.active.flatMap((c) => c.healthChecks ?? []).find(sellTrigger);
  if (fired) return { action: "sell", why: `레드라인 발동·붕괴 — ${fired.cond}` };
  if (health == null) return { action: "review", why: "건강도 미기록 — 판정 불가" };
  if (health > WEAK_HEALTH_MAX) return { action: "hold", why: `건강도 ${health}/10 — 논제 유지` };
  const t = groupTarget(g);
  const iv = t?.source === "fairValue" ? t.price : null;
  const now = lead.priceNow;
  if (iv == null || now == null || now <= 0) {
    return { action: "review", why: `건강도 ${health}/10 · 내재가치 미기록 — 재평가로 내재가치부터 산출` };
  }
  const pct = ((now - iv) / iv) * 100;
  const rel = `현재가가 내재가치 $${iv.toFixed(0)}의 ${pct >= 0 ? "+" : ""}${pct.toFixed(0)}%`;
  return now >= iv
    ? { action: "trim", why: `건강도 ${health}/10 · ${rel} — 약해지는데 할인도 없다` }
    : { action: "freeze", why: `건강도 ${health}/10 · ${rel} — 이미 가치 아래라 투매하지 않고 증액만 멈춘다` };
}

export function groupTheses(calls: ScoredCall[]): ThesisGroup[] {
  const byTicker = new Map<string, ScoredCall[]>();
  for (const c of calls) {
    const k = c.ticker.trim().toUpperCase();
    byTicker.set(k, [...(byTicker.get(k) ?? []), c]);
  }

  const groups: ThesisGroup[] = [];
  for (const [ticker, list] of byTicker) {
    // 스킬별 최신 1건 = 그 출처가 현재 말하고 있는 것. 같은 스킬의 옛 콜은 갱신됐다.
    const latestPerSkill = new Map<string, ScoredCall>();
    for (const c of list) if (!latestPerSkill.has(c.skill)) latestPerSkill.set(c.skill, c);

    const candidates = Array.from(latestPerSkill.values());
    // 대체 규칙(TASK-170): 살아있는 콜 중 최신 판단에서 SUPERSEDE_DAYS 안쪽만 논제로 남긴다.
    const liveAll = candidates.filter(isLive);
    const newestDate = liveAll.reduce((m, c) => (c.date > m ? c.date : m), "");
    const live = liveAll.filter((c) => daysBetween(c.date, newestDate) <= SUPERSEDE_DAYS);
    // 전부 채점이 끝났으면 종목을 숨기지 않고 최신 1건으로 남긴다 — 추적 대상에서
    // 조용히 사라지면 "그 종목은 어떻게 됐나"를 볼 길이 없어진다.
    const resolvedOnly = live.length === 0;
    const active = resolvedOnly ? candidates.slice(0, 1) : live;
    const activeIds = new Set(active.map((c) => c.id));

    const conflict = detectConflict(active);
    groups.push({
      ticker,
      active,
      history: list.filter((c) => !activeIds.has(c.id)),
      conflict,
      // 채점이 끝난 종목(resolvedOnly)은 추적 대상이 아니라 이력이라 갱신을 요구하지 않는다.
      refresh: resolvedOnly ? [] : detectRefresh(active),
      resolvedOnly,
    });
  }

  // 살아있는 논제가 있는 종목 먼저, 그 안에서는 최근 갱신순.
  return groups.sort((a, b) => {
    if (a.resolvedOnly !== b.resolvedOnly) return a.resolvedOnly ? 1 : -1;
    const da = a.active[0]?.date ?? "";
    const db = b.active[0]?.date ?? "";
    return da < db ? 1 : da > db ? -1 : a.ticker.localeCompare(b.ticker);
  });
}
