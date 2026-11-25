"use client";
// 보유 종목 일괄 점검 모달 — 상단바 '보유 점검' 버튼이 연다.
// "지금 들고 있는 종목 중 어느 스킬을 더 돌려야 하는가"를 한 화면에 모으고, 명령을 복사해
// 터미널(Claude Code)에 바로 붙여넣게 한다. 판정 규칙은 lib/holdings-review.ts 가 전부 맡는다.
//
// 데이터는 **열 때** 가져온다 — /api/calls 는 티커마다 Yahoo 시세를 실측하고 실적일도 외부 조회라,
// 누르지도 않을 버튼 때문에 상단바가 매번 돌릴 이유가 없다.

import { useCallback, useEffect, useMemo, useState } from "react";
import { readJsonSafe } from "@/lib/fetch-json";
import { useBodyScrollLock } from "@/lib/use-body-scroll-lock";
import { useModalA11y } from "@/lib/use-modal-a11y";
import { fetchHoldingsShared, holdingsCache, hydratePortfolioCache } from "@/lib/portfolio-cache";
import type { Holding } from "@/lib/toss";
import type { ScoredCall } from "@/lib/calls";
import type { ReportFile } from "@/lib/reports-store";
import type { EarningsInfo } from "@/lib/earnings-day";
import { groupTheses } from "@/lib/thesis-groups";
import { reviewHoldings, SKILL_COST, type ReviewSeverity, type TickerReview } from "@/lib/holdings-review";
import { callHealth } from "./track-record/meta";
import { Button, StatusChip, type ChipTone } from "./primitives";

const SEVERITY: Record<ReviewSeverity, { tone: ChipTone; label: string }> = {
  danger: { tone: "danger", label: "필수" },
  warn: { tone: "warn", label: "권장" },
  info: { tone: "neutral", label: "예정" },
};

type Loaded = { holdings: Holding[]; calls: ScoredCall[]; files: ReportFile[] | null; earnings: Record<string, EarningsInfo>; warning: string | null };

export function HoldingsReviewModal({ files, onClose }: { files: ReportFile[] | null; onClose: () => void }) {
  useBodyScrollLock();
  const dialogRef = useModalA11y<HTMLDivElement>(onClose);
  const [data, setData] = useState<Loaded | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        hydratePortfolioCache();
        // 보고서 목록도 열 때마다 새로 받는다 — 방금 돌린 스킬의 산출물(실적 보고서 등)이
        // 상위의 옛 목록 때문에 '미점검'으로 남지 않게.
        const [h, c, rep] = await Promise.all([
          fetchHoldingsShared().catch(() => null),
          fetch("/api/calls").then(readJsonSafe),
          fetch("/api/reports", { cache: "no-store" }).then(readJsonSafe).catch(() => null),
        ]);
        const freshFiles: ReportFile[] | null = Array.isArray(rep?.files) ? rep.files : null;
        let holdings: Holding[] = Array.isArray(h?.holdings) ? h.holdings : [];
        let warning: string | null = null;
        // 토스가 비어 오면(IP 미등록·레이트리밋) 마지막으로 본 보유 목록으로 판정한다 — 그 사실을 화면에 밝힌다.
        if (holdings.length === 0 && holdingsCache && holdingsCache.length > 0) {
          holdings = holdingsCache;
          warning = "토스 잔고 조회 실패 — 마지막으로 받은 보유 목록으로 점검했다.";
        }
        if (holdings.length === 0) {
          if (alive) setError(h?.error ? `보유 종목을 불러오지 못했다: ${h.error}` : "보유 종목이 없다.");
          return;
        }
        const tickers = holdings.map((x) => x.ticker.trim().toUpperCase());
        const e = await fetch(`/api/earnings-calendar?tickers=${encodeURIComponent(tickers.join(","))}`)
          .then(readJsonSafe)
          .catch(() => null);
        const earnings: Record<string, EarningsInfo> = {};
        for (const x of (Array.isArray(e?.earnings) ? e.earnings : []) as EarningsInfo[]) {
          if (x && typeof x.ticker === "string") earnings[x.ticker.toUpperCase()] = x;
        }
        if (!e) warning = [warning, "실적일 조회 실패 — 실적 점검 항목은 빠져 있다."].filter(Boolean).join(" ");
        if (c?.error) throw new Error(String(c.error));
        if (alive) setData({ holdings, calls: Array.isArray(c?.calls) ? c.calls : [], files: freshFiles, earnings, warning });
      } catch (err) {
        if (alive) setError(`점검 데이터를 불러오지 못했다: ${String(err)}`);
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  const reviews = useMemo<TickerReview[] | null>(() => {
    if (!data) return null;
    return reviewHoldings({
      heldTickers: data.holdings.map((h) => h.ticker),
      groups: groupTheses(data.calls),
      files: data.files ?? files ?? [],
      earnings: data.earnings,
      healthOf: (c) => callHealth(c),
    });
  }, [data, files]);

  const nameOf = useMemo(() => new Map((data?.holdings ?? []).map((h) => [h.ticker.trim().toUpperCase(), h.name])), [data]);
  // '예정'은 아직 돌릴 수 없는 것이라 일괄 복사에서 뺀다.
  const actionable = useMemo(
    () => (reviews ?? []).flatMap((r) => r.items.filter((i) => i.severity !== "info").map((i) => i.command)),
    [reviews]
  );
  const heldReviews = (reviews ?? []).filter((r) => r.held);
  const watchReviews = (reviews ?? []).filter((r) => !r.held);
  const flagged = heldReviews.filter((r) => r.worst != null);
  const clean = heldReviews.filter((r) => r.worst == null);
  // 관찰 논제는 이상 있는 것만 보여 준다 — 이상 없는 관찰 종목까지 나열하면 목록만 길어진다.
  const watchFlagged = watchReviews.filter((r) => r.worst != null);

  const copy = useCallback(async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied((k) => (k === key ? null : k)), 1500);
    } catch {
      // 클립보드 권한이 없으면 명령이 화면에 그대로 있으니 손으로 복사하면 된다.
    }
  }, []);

  const renderReview = (r: TickerReview) => (
    <div key={r.ticker} className="rounded-xl bg-canvas-soft p-4">
      <div className="flex items-baseline gap-2 mb-3">
        <span className="font-mono font-bold text-ink">{r.ticker}</span>
        {nameOf.get(r.ticker) && <span className="text-xs text-mute truncate">{nameOf.get(r.ticker)}</span>}
        {!r.held && <span className="text-xs text-mute">관찰</span>}
      </div>
      <div className="flex flex-col gap-3">
        {r.items.map((it) => {
          const key = `${r.ticker}:${it.skill}`;
          return (
            <div key={key} className="flex flex-col gap-1.5">
              <div className="flex items-center gap-2 flex-wrap">
                <StatusChip tone={SEVERITY[it.severity].tone} dot>
                  {SEVERITY[it.severity].label}
                </StatusChip>
                <code className="font-mono text-sm text-ink break-all">{it.command}</code>
                {SKILL_COST[it.skill] && <span className="text-xs text-mute">≈{SKILL_COST[it.skill]} 토큰</span>}
                <button
                  type="button"
                  onClick={() => copy(key, it.command)}
                  className="ml-auto rounded-full px-3 min-h-9 text-xs text-body hover:text-ink hover:bg-canvas-mid transition-colors"
                >
                  {copied === key ? "복사됨" : "복사"}
                </button>
              </div>
              <ul className="pl-1 flex flex-col gap-1">
                {it.reasons.map((reason, i) => (
                  <li key={i} className="text-xs text-body leading-relaxed">
                    · {reason}
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
    </div>
  );

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="보유·관찰 점검"
        tabIndex={-1}
        className="w-full max-w-2xl max-h-[85vh] flex flex-col rounded-2xl bg-canvas-card focus:outline-none"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 p-6 pb-4">
          <div>
            <h3 className="text-lg font-bold text-ink tracking-[-0.02em]">보유·관찰 점검</h3>
            <p className="text-sm text-mute mt-1">
              {reviews
                ? `보유 ${heldReviews.length}종목 · 관찰 ${watchReviews.length}종목 · 실행할 스킬 ${actionable.length}건`
                : error
                  ? "점검하지 못했다"
                  : "판단 기록부 · 실적일 · 보고서를 대조하는 중…"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="닫기"
            className="shrink-0 rounded-full w-11 h-11 flex items-center justify-center text-mute hover:text-ink hover:bg-canvas-soft transition-colors"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-6 pb-4 flex flex-col gap-3">
          {error && <p className="text-sm text-danger">{error}</p>}
          {!reviews && !error && <p className="text-sm text-mute">불러오는 중…</p>}
          {data?.warning && <p className="text-xs text-warn">{data.warning}</p>}

          {reviews && <h4 className="eyebrow text-[10px] text-mute">보유 종목</h4>}
          {reviews && flagged.length === 0 && (
            <p className="rounded-xl bg-canvas-soft p-4 text-sm text-body">추가로 돌릴 스킬이 없다 — 모든 보유 종목의 판단이 최신이다.</p>
          )}

          {flagged.map((r) => renderReview(r))}

          {clean.length > 0 && (
            <p className="text-xs text-mute">
              이상 없음 {clean.length}종목: <span className="font-mono text-body">{clean.map((r) => r.ticker).join(" · ")}</span>
            </p>
          )}

          {reviews && (
            <h4 className="eyebrow text-[10px] text-mute mt-3">
              관찰 논제 {watchFlagged.length > 0 ? `· 이상 ${watchFlagged.length}/${watchReviews.length}` : ""}
            </h4>
          )}
          {reviews && watchFlagged.length === 0 && (
            <p className="rounded-xl bg-canvas-soft p-4 text-sm text-body">
              {watchReviews.length === 0 ? "관찰 중인 논제가 없다." : "관찰 논제에 갱신 필요·충돌·제외 후보가 없다."}
            </p>
          )}
          {watchFlagged.map((r) => renderReview(r))}
        </div>


        <div className="flex items-center justify-between gap-3 border-t border-hairline px-6 py-4">
          <p className="text-xs text-mute">
            명령은 터미널(Claude Code)에 붙여넣어 실행한다. &lsquo;예정&rsquo;은 복사에서 빠진다.
          </p>
          <Button
            variant="primary"
            size="sm"
            disabled={actionable.length === 0}
            onClick={() => copy("__all__", actionable.join("\n"))}
          >
            {copied === "__all__" ? "복사됨" : `명령 ${actionable.length}건 복사`}
          </Button>
        </div>
      </div>
    </div>
  );
}
