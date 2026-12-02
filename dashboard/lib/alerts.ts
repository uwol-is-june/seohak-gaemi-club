// 지표 감시 경보 — tools/watch_metrics.py 가 쓰는 data/_live/alerts.json 스냅샷 (TASK-198).
//
// 판정은 전부 파이썬 감시기가 한다(가격·공시 트리거 · 콜로 확인된 경보 제외). 대시보드는
// 스냅샷을 읽어 종목별로 묶어 보여줄 뿐이다 — 같은 판정을 두 곳에서 하면 어긋난다.
// 🔴 data/_live/ 는 .gitignore 대상이다(보유 종목이 드러남). 파일이 없으면 경보 없음으로 본다.

export type AlertSeverity = "high" | "mid";

export interface MetricAlert {
  id: string;
  ticker: string;
  trigger: "move-1d" | "move-5d" | "ladder" | "no-chase" | "filing" | "8-K" | string;
  severity: AlertSeverity;
  /** 사건 날짜(YYYY-MM-DD). 이 날 이후 콜이 기록되면 감시기가 경보를 뺀다. */
  since: string;
  title: string;
  detail: string;
  /** 권장 스킬("/news-pulse" 등). 안내만이면 빈 문자열. */
  skill: string;
  firstSeen?: string;
  new?: boolean;
}

export interface AlertSnapshot {
  generatedAt: string | null;
  asOfClose: string | null;
  alerts: MetricAlert[];
}

export const EMPTY_SNAPSHOT: AlertSnapshot = { generatedAt: null, asOfClose: null, alerts: [] };

/** 스냅샷 JSON 문자열 → 검증된 스냅샷. 깨진 파일·모양이 다른 항목은 조용히 버린다. */
export function parseAlertSnapshot(raw: string | null): AlertSnapshot {
  if (!raw) return EMPTY_SNAPSHOT;
  let obj: unknown;
  try {
    obj = JSON.parse(raw);
  } catch {
    return EMPTY_SNAPSHOT;
  }
  if (!obj || typeof obj !== "object") return EMPTY_SNAPSHOT;
  const o = obj as Record<string, unknown>;
  const list = Array.isArray(o.alerts) ? o.alerts : [];
  const alerts = list.filter(
    (a): a is MetricAlert =>
      !!a &&
      typeof a === "object" &&
      typeof (a as MetricAlert).ticker === "string" &&
      typeof (a as MetricAlert).title === "string" &&
      ((a as MetricAlert).severity === "high" || (a as MetricAlert).severity === "mid")
  );
  return {
    generatedAt: typeof o.generatedAt === "string" ? o.generatedAt : null,
    asOfClose: typeof o.asOfClose === "string" ? o.asOfClose : null,
    alerts,
  };
}

/** 티커 → 경보 목록(high 먼저). */
export function alertsByTicker(alerts: MetricAlert[]): Map<string, MetricAlert[]> {
  const m = new Map<string, MetricAlert[]>();
  for (const a of alerts) {
    const t = a.ticker.toUpperCase();
    const arr = m.get(t) ?? [];
    arr.push(a);
    m.set(t, arr);
  }
  for (const arr of m.values()) arr.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1));
  return m;
}

/** 종목 경보 묶음의 대표 등급 — 하나라도 high 면 high. */
export function topSeverity(list: MetricAlert[]): AlertSeverity | null {
  if (list.length === 0) return null;
  return list.some((a) => a.severity === "high") ? "high" : "mid";
}

/** 칩 툴팁 — 경보마다 한 줄 "제목 → 스킬 (상세)". */
export function alertTitle(list: MetricAlert[]): string {
  return list.map((a) => `${a.title}${a.skill ? ` → ${a.skill}` : ""}\n  ${a.detail}`).join("\n");
}
