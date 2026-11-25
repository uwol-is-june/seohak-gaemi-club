// 실행 보류 메모 — "이 스킬은 지금 말고 그날 돌린다"(tools/record_deferral.py · data/deferrals.jsonl).
//
// 미룬 이유는 판단이 아니라 일정이라 판단 기록부(calls.jsonl · 채점 대상)에 넣지 않는다.
// 그런데 기록하지 않으면 카드의 사유가 옛 콜의 것만 남아 "왜 아직 안 돌렸지?"가 보이지 않았다
// (2026-11-10 POWL — 실적 6일 전이라 미뤘는데 6일 뒤 대화 기록을 뒤져야 답이 나왔다).
//
// 살아있는 메모 규칙은 tools/record_deferral.py active_deferrals 와 같아야 한다:
//   종목별 마지막 줄만 본다 · 해제(cancel)면 끝 · 그 뒤 그 종목 콜이 기록됐으면 끝(= 실행함).
//   runAfter ≤ 오늘이면 due(실행 시점 도래).

export type Deferral = {
  ticker: string;
  skill?: string;
  runAfter?: string; // YYYY-MM-DD
  why?: string;
  plan?: string;
  date?: string;
  recordedAt?: string;
  cancel?: boolean;
};

export type ActiveDeferral = Deferral & { due: boolean };

export function parseDeferrals(raw: string): Deferral[] {
  const out: Deferral[] = [];
  for (const line of raw.split("\n")) {
    const t = line.trim();
    if (!t) continue;
    try {
      const obj = JSON.parse(t);
      if (obj && typeof obj.ticker === "string") out.push(obj as Deferral);
    } catch {
      // 깨진 줄 무시
    }
  }
  return out;
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function activeDeferrals(
  deferrals: Deferral[],
  calls: { ticker: string; recordedAt?: string }[],
  today: string // YYYY-MM-DD
): ActiveDeferral[] {
  const last = new Map<string, Deferral>();
  for (const d of [...deferrals].sort((a, b) => ((a.recordedAt ?? "") < (b.recordedAt ?? "") ? -1 : 1))) {
    last.set(d.ticker.toUpperCase(), d);
  }
  const latestCall = new Map<string, string>();
  for (const c of calls) {
    const t = c.ticker.toUpperCase();
    const ra = c.recordedAt ?? "";
    if (ra > (latestCall.get(t) ?? "")) latestCall.set(t, ra);
  }
  const out: ActiveDeferral[] = [];
  for (const [t, d] of last) {
    if (d.cancel) continue;
    if ((latestCall.get(t) ?? "") > (d.recordedAt ?? "")) continue;
    const ra = d.runAfter ?? "";
    out.push({ ...d, ticker: t, due: DATE_RE.test(ra) && ra <= today });
  }
  return out.sort((a, b) => ((a.runAfter ?? "") < (b.runAfter ?? "") ? -1 : 1));
}
