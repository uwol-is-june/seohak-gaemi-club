// 보유 종목 일괄 점검 — "지금 들고 있는 종목 중 어느 스킬을 더 돌려야 하는가".
//
// 상단바 '보유 점검' 버튼이 쓴다. 새 판정 규칙을 만들지 않고 **이미 화면 곳곳에 흩어진
// 판정을 보유 종목 축으로 모으기만** 한다 — 같은 조건을 두 곳에서 따로 계산하면 둘이 어긋난다.
//   - 갱신 필요(분기 검토 경과 · 밴드 이탈 · 원장≠래더 · 외부 적정가 이탈) → thesis-groups detectRefresh
//   - 재평가 필요(건강도 4 이하 2회 연속)                                 → thesis-groups lowHealthStreak
//   - 실적 발표 후 미점검                                                 → earnings-day earningsReviewedAt
//   - 논제 충돌(7일 안 서로 다른 출처가 다른 말)                          → thesis-groups detectConflict
// 관찰 논제(미보유 · 제외 아님 · 채점 진행 중)도 같은 판정으로 훑는다 — 보유 점검만 보면
// 관찰 논제의 갱신 필요·충돌·제외 후보가 트랙레코드 탭을 펼쳐야만 보였다.
// 여기서 새로 보는 건 보유 종목에만 해당하는 두 가지뿐이다:
//   - 판단 기록이 아예 없다(토스로 샀는데 논제가 없다)
//   - 살아있는 판단에 keep/buy 가 없다(CLAUDE.md "⚠️ 보유 중 — keep 콜 필요")
//
// node 로 직접 돌리는 테스트가 있어 값 import 는 확장자를 붙인다(lib/*.test.ts 규약).

import type { ScoredCall } from "./calls";
import { isExcluded, lowHealthStreak, type ThesisGroup } from "./thesis-groups.ts";
import { earningsReviewedAt, type EarningsInfo, type EarningsReportInput } from "./earnings-day.ts";

export type ReviewSeverity = "danger" | "warn" | "info";

export interface ReviewItem {
  /** 돌릴 스킬(슬래시 없이). */
  skill: string;
  /** 터미널에 그대로 붙여넣을 명령. */
  command: string;
  severity: ReviewSeverity;
  reasons: string[];
}

export interface TickerReview {
  ticker: string;
  /** 보유 종목이면 true, 관찰 논제면 false. */
  held: boolean;
  items: ReviewItem[];
  /** 가장 심각한 항목 — 정렬·표시용. 항목이 없으면 null(점검 이상 없음). */
  worst: ReviewSeverity | null;
}

/** 실적 발표 후 이 일수 안이면 '실적 점검 미실행'으로 본다 — 한 분기. 그보다 오래면 다음 실적을 기다린다. */
export const EARNINGS_DUE_DAYS = 60;
/** 다가오는 실적을 미리 알려 줄 창(일). */
export const EARNINGS_SOON_DAYS = 7;

/** 1회 실행 정상 토큰 범위 — CLAUDE.md '토큰 예산' 표. 돌리기 전에 비용이 보여야 한다. */
export const SKILL_COST: Record<string, string> = {
  "thesis-tracker": "1~3M",
  "earnings-team": "1~3M",
  "news-pulse": "1~3M",
  "investment-checklist": "2~5M",
  "investment-team": "5~10M",
};

const RANK: Record<ReviewSeverity, number> = { danger: 0, warn: 1, info: 2 };

function dayDiff(fromMs: number, toMs: number): number {
  return Math.floor((toMs - fromMs) / 86_400_000);
}

export function reviewHoldings({
  heldTickers,
  groups,
  files,
  earnings,
  healthOf,
  now = new Date(),
}: {
  heldTickers: string[];
  groups: ThesisGroup[];
  /** 보고서 목록 — 논제 파일 유무와 실적 보고서 발행 시각을 본다. */
  files: (EarningsReportInput & { path?: string })[];
  /** 티커(대문자) → 실적일. 비어 있으면 실적 규칙만 건너뛴다. */
  earnings: Record<string, EarningsInfo>;
  /** 화면의 건강도 규칙(숫자 필드 우선 · 옛 콜은 텍스트 폴백)을 그대로 받는 주입점. */
  healthOf: (c: ScoredCall) => number | null;
  now?: Date;
}): TickerReview[] {
  const nowMs = now.getTime();
  const byTicker = new Map(groups.map((g) => [g.ticker.trim().toUpperCase(), g]));
  const reviewedAt = earningsReviewedAt(files);
  const thesisFiles = new Set(
    files
      .filter((f) => f.company && f.name.toUpperCase() === `${f.company.trim().toUpperCase()}-THESIS.MD`)
      .map((f) => (f.company as string).trim().toUpperCase())
  );

  const heldSet = new Set(heldTickers.map((t) => t.trim().toUpperCase()).filter(Boolean));
  // 관찰 논제 — 미보유 · 제외(전부 avoid) 아님 · 채점이 끝난 이력(resolvedOnly) 아님.
  const watchTickers = groups
    .filter((g) => !g.resolvedOnly && !isExcluded(g))
    .map((g) => g.ticker.trim().toUpperCase())
    .filter((t) => !heldSet.has(t));

  const out: TickerReview[] = [];
  for (const [ticker, held] of [
    ...Array.from(heldSet).map((t) => [t, true] as const),
    ...Array.from(new Set(watchTickers)).map((t) => [t, false] as const),
  ]) {
    // 같은 스킬로 가는 사유는 한 명령으로 합친다 — 같은 스킬을 두 번 돌리라고 하면 토큰만 두 배다.
    const bySkill = new Map<string, ReviewItem>();
    const add = (skill: string, severity: ReviewSeverity, reason: string, command?: string) => {
      const cur = bySkill.get(skill);
      if (cur) {
        cur.reasons.push(reason);
        if (RANK[severity] < RANK[cur.severity]) cur.severity = severity;
        if (command) cur.command = command;
        return;
      }
      bySkill.set(skill, { skill, command: command ?? `/${skill} ${ticker}`, severity, reasons: [reason] });
    };

    const hasThesis = thesisFiles.has(ticker);
    const establish = `/thesis-tracker ${ticker} 논제수립`;
    const g = byTicker.get(ticker);

    if (!held) {
      // 관찰 논제 — 위에서 g 가 있는 종목만 골랐다.
      const wg = g as ThesisGroup;
      const streak = lowHealthStreak(wg, healthOf);
      if (streak) {
        add(
          "thesis-tracker",
          "warn",
          `제외 후보 — 건강도 ${streak.values.map((v) => `${v.date} ${v.health}/10`).join(" · ")}. 재검토 후 그대로면 avoid 로 뺀다`
        );
      }
      if (wg.conflict) {
        for (const r of wg.conflict.reasons) add("thesis-tracker", "warn", `논제 충돌 — ${r}`);
      }
      for (const f of wg.refresh) {
        for (const r of f.reasons) add(f.skill, "warn", `${r} (${f.date} 판단)`);
      }
    } else if (!g) {
      add(
        "thesis-tracker",
        "danger",
        "보유 중인데 판단 기록이 없다 — 왜 들고 있는지(논제·레드라인·증액 래더)가 어디에도 없다",
        hasThesis ? undefined : establish
      );
    } else {
      const live = g.resolvedOnly ? [] : g.active;
      if (!live.some((c) => c.call === "keep" || c.call === "buy")) {
        const leadLabel = live[0] ? `살아있는 판단이 ${live.map((c) => c.call).join("·")}뿐` : "살아있는 판단이 없다(전부 채점 종료)";
        add(
          "thesis-tracker",
          "danger",
          `보유 중인데 keep 콜이 없다 — ${leadLabel}. hold 는 하락을 예측해 보유와 정반대로 채점된다`,
          hasThesis ? undefined : establish
        );
      }

      const streak = lowHealthStreak(g, healthOf);
      if (streak) {
        add(
          "thesis-tracker",
          "danger",
          `재평가 필요 — 건강도 ${streak.values.map((v) => `${v.date} ${v.health}/10`).join(" · ")}. 새 내재가치 vs 현재가로 보유·감량·매도를 정한다`
        );
      }

      if (g.conflict) {
        for (const r of g.conflict.reasons) add("thesis-tracker", "warn", `논제 충돌 — ${r}`);
      }

      for (const f of g.refresh) {
        for (const r of f.reasons) add(f.skill, "warn", `${r} (${f.date} 판단)`);
      }
    }

    // 실적 — 발표 후 실적 보고서가 없으면 earnings-team.
    const e = held ? earnings[ticker] : undefined;
    if (e) {
      const lastMs = [e.lastEpochMs, e.epochMs].filter((v): v is number => typeof v === "number" && v <= nowMs);
      const last = lastMs.length ? Math.max(...lastMs) : null;
      if (last != null) {
        const since = dayDiff(last, nowMs);
        const done = (reviewedAt[ticker] ?? 0) >= last;
        if (!done && since <= EARNINGS_DUE_DAYS) {
          const d = new Date(last).toISOString().slice(0, 10);
          add("earnings-team", "warn", `실적 발표(${d}, ${since}일 전) 후 실적 점검 보고서가 없다`);
        }
      }
      if (typeof e.epochMs === "number" && e.epochMs > nowMs) {
        const until = Math.ceil((e.epochMs - nowMs) / 86_400_000);
        if (until <= EARNINGS_SOON_DAYS) {
          add("earnings-team", "info", `실적 발표 D-${until}(${e.date}${e.estimate ? " 추정" : ""}) — 발표 후 실행`);
        }
      }
    }

    const items = Array.from(bySkill.values()).sort((a, b) => RANK[a.severity] - RANK[b.severity]);
    out.push({ ticker, held, items, worst: items[0]?.severity ?? null });
  }

  return out.sort((a, b) => {
    if (a.held !== b.held) return a.held ? -1 : 1;
    const ra = a.worst ? RANK[a.worst] : 9;
    const rb = b.worst ? RANK[b.worst] : 9;
    return ra !== rb ? ra - rb : a.ticker.localeCompare(b.ticker);
  });
}
