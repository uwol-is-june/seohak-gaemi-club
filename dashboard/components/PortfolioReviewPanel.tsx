"use client";
// '포트폴리오 점검' 탭 본문.
//
// 네 분기는 **같은 명령(/portfolio-review)** 을 언제 돌리느냐만 다르다. 그래서 분기마다
// 실행 카드를 두지 않고, 위에는 "마지막으로 언제 했고 다음은 언제인가"를 요약하는 카드
// 하나, 아래에는 분기 일정을 **오늘 기준 시간순** 타임라인 한 줄로 둔다.
// 결과는 매번 reports/portfolio-latest.md 를 덮어쓰므로 날짜를 함께 보여야 언제 것인지 안다.

import { type Flow } from "@/lib/flows";
import { quarterDue, quarterBadge, fmtDue, type QuarterDue } from "@/lib/quarter-due";
import { Button } from "./primitives/Button";
import { StatusChip, type ChipTone } from "./primitives/StatusChip";

const DAY_MS = 86_400_000;

function tone(d: QuarterDue): ChipTone {
  if (d.state === "done") return "success";
  if (d.state === "due") return "warn";
  return "neutral";
}

export function PortfolioReviewPanel({
  flow,
  report,
  onOpenReport,
  onLaunch,
}: {
  flow: Flow;
  /** reports/portfolio-latest.md (없으면 null) */
  report: { path: string; name: string; committedAt?: string | null } | null;
  onOpenReport: (path: string) => void;
  onLaunch: () => void;
}) {
  const today = new Date();
  // 최신 점검 보고서의 갱신 시각 — '이번 분기는 이미 했나'를 판정하는 근거.
  const reviewedAt = report?.committedAt ? new Date(report.committedAt) : null;
  const daysAgo = reviewedAt ? Math.max(0, Math.floor((today.getTime() - reviewedAt.getTime()) / DAY_MS)) : null;

  // 오늘 기준 시간순 — 방금 끝냈거나 지금 할 차례인 분기가 맨 앞에 온다.
  const dues = (flow.quarters ?? [])
    .map((q) => ({ q, due: quarterDue(q.dueMonth, q.dueDay, today, reviewedAt) }))
    .sort((a, b) => a.due.date.getTime() - b.due.date.getTime());
  // '다음 점검'은 아직 안 끝난 첫 분기다(끝난 분기를 다음이라 부르지 않는다).
  const next = dues.find((x) => x.due.state !== "done") ?? null;
  // 마지막 점검이 어느 분기 몫이었는지 — 창 안에서 완료 판정된 분기.
  const doneQ = dues.find((x) => x.due.state === "done") ?? null;
  const nowDue = next?.due.state === "due";

  return (
    <div className="flex flex-col gap-4">
      {flow.subtitle && <p className="text-sm text-mute leading-relaxed">{flow.subtitle}</p>}

      {/* 요약 — 마지막 점검 · 다음 점검 · 실행 */}
      <section className="rounded-2xl bg-canvas-card p-5">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="rounded-xl bg-canvas-soft p-4">
            <div className="eyebrow mb-2">마지막 점검</div>
            {reviewedAt ? (
              <>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="font-mono text-xl font-bold text-ink">{fmtDue(reviewedAt)}</span>
                  <span className="text-sm text-mute">{daysAgo === 0 ? "오늘" : `${daysAgo}일 전`}</span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-mute">
                  {doneQ && (
                    <StatusChip tone="success" size="sm">
                      {doneQ.q.label} 완료
                    </StatusChip>
                  )}
                  <span className="font-mono">{report?.name}</span>
                </div>
              </>
            ) : (
              <p className="text-sm text-mute">아직 포트폴리오 점검 보고서가 없습니다.</p>
            )}
          </div>

          <div className="rounded-xl bg-canvas-soft p-4">
            <div className="eyebrow mb-2">다음 점검</div>
            {next ? (
              <>
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <span className="text-xl font-bold text-ink">{next.q.label}</span>
                  <span className="font-mono text-sm text-mute">{fmtDue(next.due.date)}</span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-mute">
                  <StatusChip tone={tone(next.due)} size="sm">
                    {quarterBadge(next.due)}
                  </StatusChip>
                  <span>{next.q.note}</span>
                </div>
              </>
            ) : (
              <p className="text-sm text-mute">—</p>
            )}
          </div>
        </div>

        <div className="mt-4 flex flex-wrap items-center gap-2">
          {report && (
            <Button variant="secondary" size="sm" pill onClick={() => onOpenReport(report.path)}>
              최신 보고서 보기
            </Button>
          )}
          {/* 지금 할 차례일 때만 primary — 아니면 언제든 돌릴 수는 있게 보조 버튼으로 둔다. */}
          <Button variant={nowDue ? "primary" : "ghost"} size="sm" pill onClick={onLaunch}>
            점검 실행
          </Button>
          <span className="text-xs text-mute">
            모든 분기 공통 명령 <code className="font-mono text-body">/portfolio-review</code> · 결과는 매번{" "}
            <code className="font-mono">portfolio-latest.md</code> 를 덮어쓴다
          </span>
        </div>
      </section>

      {/* 분기 일정 — 오늘 기준 시간순 */}
      <section className="rounded-2xl bg-canvas-card p-5">
        <div className="eyebrow mb-3">분기 일정</div>
        <ol className="grid grid-cols-2 gap-2 md:grid-cols-4">
          {dues.map(({ q, due }) => {
            const isNext = next?.q.label === q.label;
            return (
              <li
                key={q.label}
                className={`rounded-xl p-3 ${isNext ? "bg-canvas-mid" : "bg-canvas-soft"}`}
                aria-current={isNext ? "step" : undefined}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className={`text-sm ${isNext ? "font-bold text-ink" : "text-body"}`}>{q.label}</span>
                  <StatusChip tone={tone(due)} size="sm">
                    {quarterBadge(due)}
                  </StatusChip>
                </div>
                <div className="mt-1 font-mono text-xs text-mute">{fmtDue(due.date)}</div>
                <div className="mt-0.5 text-[11px] text-mute">{q.note}</div>
              </li>
            );
          })}
        </ol>
      </section>
    </div>
  );
}
