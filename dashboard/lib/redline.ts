// 건강도 근거(healthChecks) 중 레드라인 발동 판별(2026-11-24). tools/record_call.py redline_fired 와 같은 규칙.
//
// 왜 문구까지 보나 — 2026-11-18 NVDA: 정성 레드라인 "Huang 이탈"이 실제 발동했는데 근거를
// "경영 연속성 — … (정성 RL Huang 이탈 발동) | 미정" 으로 적었다. 예전 판정은 한글 '레드라인' +
// 상태 '미충족'만 봤기 때문에 'RL' 표기·'미정' 상태를 놓쳐 처방이 매도 대신 '증액 중단'으로 떴다.
// record_call.py 게이트 8 이 새 기록에선 이 형태를 막지만, 이미 박제된 원장 줄은 여기서 잡는다.
//
// ⚠️ import 가 없어야 plain node 로 테스트가 돈다(lib/*.test.ts 규약).

import type { HealthCheck } from "./calls";

const REDLINE_COND_RE = /레드라인|(?<![A-Za-z])RL\d*(?![A-Za-z])/;
// "미발동" · "0 발동" · "0건 발동" · "0/7 발동" 은 발동이 아니다.
const NOT_FIRED_RE = /미발동|(?<![\d/])0\s*(?:건|개|\/\s*\d+)?\s*발동/;
const BREAKDOWN_RE = /붕괴/;

export function isRedlineCond(cond: string): boolean {
  return REDLINE_COND_RE.test(cond);
}

/** 문구가 '발동'을 말하는가(미발동·0건 발동 제외). */
export function saysFired(cond: string): boolean {
  return cond.includes("발동") && !NOT_FIRED_RE.test(cond);
}

/** 레드라인 근거가 발동 상태인가 — 상태가 미충족이거나, 문구가 발동을 말하면 발동이다. */
export function redlineFired(k: HealthCheck): boolean {
  return isRedlineCond(k.cond) && (k.status === "unmet" || saysFired(k.cond));
}

/** 처방을 매도로 만드는 근거 — 발동한 레드라인 또는 미충족 '붕괴' 근거. */
export function sellTrigger(k: HealthCheck): boolean {
  return redlineFired(k) || (BREAKDOWN_RE.test(k.cond) && k.status === "unmet");
}
