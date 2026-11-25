// 실행 보류 메모 테스트 — tools/test_record_deferral.py 와 같은 시나리오(규칙 파리티).
// 실행(Node 24+ 타입 스트리핑):  node dashboard/lib/deferrals.test.ts
import { activeDeferrals, parseDeferrals, type Deferral } from "./deferrals.ts";

const failures: string[] = [];
function check(name: string, got: unknown, want: unknown) {
  if (JSON.stringify(got) !== JSON.stringify(want)) {
    failures.push(`[${name}] 기대 ${JSON.stringify(want)} ≠ 실제 ${JSON.stringify(got)}`);
  }
}

const POWL: Deferral = {
  ticker: "POWL",
  skill: "earnings-team",
  runAfter: "2026-11-17",
  why: "FY26 Q4 실적 11/16 장후 발표",
  recordedAt: "2026-11-10T07:46:00+00:00",
};
const OLD = { ticker: "POWL", recordedAt: "2026-10-07T01:00:00+00:00" };
const NEW = { ticker: "POWL", recordedAt: "2026-11-17T09:00:00+00:00" };

check("보류 중", activeDeferrals([POWL], [OLD], "2026-11-16").map((d) => d.due), [false]);
check("시점 도래", activeDeferrals([POWL], [OLD], "2026-11-17").map((d) => d.due), [true]);
check("새 콜이 끝낸다", activeDeferrals([POWL], [OLD, NEW], "2026-11-16").length, 0);

const cancel: Deferral = { ticker: "POWL", cancel: true, recordedAt: "2026-11-12T00:00:00+00:00" };
check("해제", activeDeferrals([POWL, cancel], [], "2026-11-16").length, 0);
const again: Deferral = { ...POWL, runAfter: "2026-11-20", recordedAt: "2026-11-13T00:00:00+00:00" };
check(
  "마지막 줄 우선",
  activeDeferrals([again, POWL, cancel], [], "2026-11-16").map((d) => d.runAfter),
  ["2026-11-20"]
);

check("깨진 줄 건너뜀", parseDeferrals(`${JSON.stringify(POWL)}\n{깨짐\n\n`).length, 1);

if (failures.length) {
  console.error(failures.join("\n"));
  process.exit(1);
}
console.log("deferrals: ok");
