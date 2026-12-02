"use client";
import { readJsonSafe } from "@/lib/fetch-json";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Holding } from "@/lib/toss";
import { fmtUsd } from "@/lib/report-helpers";
import { CopyCommand } from "./primitives";
import { type Quote, MAX_AUTO_RELOADS, retryDelayMs, holdingsErrorText, holdingsCache, quotesCache, hydratePortfolioCache, commitHoldings, commitQuotes, fetchHoldingsShared } from "@/lib/portfolio-cache";

const PULSE_PERIOD = "7일";
const CHECK_THRESHOLDS = [3, 5, 10];

export function DailyCheckView() {
  const [holdings, setHoldings] = useState<Holding[] | null>(holdingsCache);
  const [holdingsError, setHoldingsError] = useState<string | null>(null);
  // 캐시가 있으면 즉시 표시하고 스피너를 건너뛴다(백그라운드 갱신만 수행).
  const [holdingsLoading, setHoldingsLoading] = useState(
    !(holdingsCache && holdingsCache.length > 0)
  );
  const [autoTries, setAutoTries] = useState(0);
  const [rateLimited, setRateLimited] = useState(false);
  const [quotes, setQuotes] = useState<Record<string, Quote> | null>(quotesCache);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);
  const [quoteAutoTries, setQuoteAutoTries] = useState(0);
  const [threshold, setThreshold] = useState(5);
  // 전체 종목 표는 접어 둔다 — 위 보유 카드와 같은 종목·현재가를 한 번 더 나열했다(2026-12-02 UX 정리).
  const [showAll, setShowAll] = useState(false);
  // 캐시된 시세가 있어도 마운트당 한 번은 백그라운드로 갱신하기 위한 플래그.
  const bgRefreshed = useRef(false);

  // 등락 체크 대상이 될 보유 목록을 로드. 토스 API는 첫 호출에 비어 오는 경우가
  // 잦아(HoldingsBanner와 동일) 에러/빈 목록이면 자동으로 재시도한다.
  const loadHoldings = useCallback(() => {
    // 캐시가 없을 때만 스피너를 띄우고, 캐시가 있으면 조용히 백그라운드 갱신한다.
    if (!(holdingsCache && holdingsCache.length > 0)) setHoldingsLoading(true);
    fetchHoldingsShared()
      .then((d) => {
        setHoldingsError(d.error ?? null);
        setRateLimited(!!d.rateLimited);
        commitHoldings(Array.isArray(d.holdings) ? d.holdings : [], setHoldings);
      })
      .catch((e) => setHoldingsError(String(e)))
      .finally(() => setHoldingsLoading(false));
  }, []);

  // 캐시 복원은 마운트 후에만(렌더 중 localStorage 접근 시 하이드레이션 불일치). HoldingsBanner 참조.
  useEffect(() => {
    hydratePortfolioCache();
    if (holdingsCache && holdingsCache.length > 0) {
      setHoldings(holdingsCache);
      setHoldingsLoading(false);
    }
    if (quotesCache) setQuotes(quotesCache);
  }, []);

  useEffect(() => {
    loadHoldings();
  }, [loadHoldings]);

  // 자동 재시도: 로딩이 끝났는데 아직 안 떴으면(에러 또는 빈 목록) 잠시 후 다시.
  // 정상 표시 중이거나 상한 도달 시 종료(백오프는 retryDelayMs — 429는 더 길게).
  useEffect(() => {
    if (holdingsLoading) return;
    if ((holdings?.length ?? 0) > 0) return;
    if (autoTries >= MAX_AUTO_RELOADS) return;
    const timer = setTimeout(() => {
      setAutoTries((n) => n + 1);
      loadHoldings();
    }, retryDelayMs(autoTries, rateLimited));
    return () => clearTimeout(timer);
  }, [holdingsLoading, holdings, holdingsError, autoTries, rateLimited, loadHoldings]);

  const runCheck = useCallback(async () => {
    if (!holdings || holdings.length === 0) return;
    setChecking(true);
    setCheckError(null);
    try {
      const tickers = holdings.map((h) => h.ticker).join(",");
      const res = await fetch(`/api/quotes?tickers=${encodeURIComponent(tickers)}`);
      const d = await readJsonSafe(res);
      const map: Record<string, Quote> = {};
      // 요소 형태를 신뢰하지 않고 ticker 가 문자열인 것만 취한다(TASK-58).
      for (const q of (Array.isArray(d.quotes) ? d.quotes : []) as Quote[]) {
        if (q && typeof q.ticker === "string") map[q.ticker] = q;
      }
      commitQuotes(map, setQuotes);
    } catch {
      setCheckError("시세를 불러오지 못했습니다.");
    } finally {
      setChecking(false);
    }
  }, [holdings]);

  // 보유 목록이 뜨면 버튼 없이 당일 등락을 자동 조회한다(포트폴리오 배너처럼).
  // 캐시된 시세가 있으면 즉시 그걸 보여주되, 마운트당 한 번은 백그라운드로 갱신한다
  // (스피너로 rows를 비우지 않음). 캐시가 없으면 성공까지 백오프로 재시도(상한까지).
  useEffect(() => {
    if (!holdings || holdings.length === 0) return; // 보유 목록 먼저
    if (checking) return; // 진행 중
    if (quotes && bgRefreshed.current) return; // 이미 캐시 표시 + 백그라운드 갱신 완료
    if (!quotes && quoteAutoTries >= MAX_AUTO_RELOADS) return;
    const delay = quoteAutoTries === 0 ? 0 : Math.min(2000 * quoteAutoTries, 10000);
    const timer = setTimeout(() => {
      bgRefreshed.current = true;
      setQuoteAutoTries((n) => n + 1);
      runCheck();
    }, delay);
    return () => clearTimeout(timer);
  }, [holdings, quotes, checking, quoteAutoTries, runCheck]);

  // 수동 새로고침: quotes를 비우면 위 자동 조회 이펙트가 즉시 다시 돈다.
  const refreshCheck = useCallback(() => {
    setQuoteAutoTries(0);
    setQuotes(null);
    setCheckError(null);
  }, []);

  const pulseCmd = (ticker: string, changePct: number | null) => {
    const move =
      changePct != null ? `당일 ${changePct >= 0 ? "+" : ""}${changePct.toFixed(1)}%` : "";
    return `/news-pulse ${ticker} ${move} 탐색기간 ${PULSE_PERIOD}`.replace(/\s+/g, " ").trim();
  };

  // 체크 후에는 당일 등락 절대값 큰 순으로 정렬(데이터 없는 항목은 뒤로).
  const rows = (holdings ?? []).map((h) => ({ h, q: quotes?.[h.ticker] ?? null }));
  if (quotes) {
    rows.sort((a, b) => {
      const av = a.q?.changePct == null ? -Infinity : Math.abs(a.q.changePct);
      const bv = b.q?.changePct == null ? -Infinity : Math.abs(b.q.changePct);
      return bv - av;
    });
  }
  const flagged = rows.filter((r) => r.q?.changePct != null && Math.abs(r.q.changePct as number) >= threshold);

  // 🔴 이 블록의 질문은 하나다 — "오늘 크게 움직여서 원인을 봐야 할 보유 종목이 있나?"(2026-12-02 UX 정리).
  // 예전엔 보유 전 종목을 표로 다시 나열해 위 보유 카드와 같은 숫자가 두 번 나왔다.
  // 이제 기준을 넘은 종목만 보이고(각자 /news-pulse 복사), 전체 표는 '전체 보기'로 접는다.
  return (
    <section className="flex flex-col gap-3 rounded-2xl bg-canvas-card p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-[15px] font-bold text-ink">오늘 크게 움직인 종목</h3>
        <div role="group" aria-label="급변동 기준" className="flex rounded-full bg-canvas-soft p-0.5">
          {CHECK_THRESHOLDS.map((t) => {
            const active = threshold === t;
            return (
              <button
                key={t}
                onClick={() => setThreshold(t)}
                aria-pressed={active}
                className={`min-h-8 rounded-full px-3 text-[12px] font-medium transition-colors active:scale-95 ${
                  active ? "bg-ink text-canvas" : "text-mute hover:text-ink"
                }`}
              >
                ±{t}%
              </button>
            );
          })}
        </div>
        <button
          onClick={refreshCheck}
          disabled={checking || !holdings || holdings.length === 0}
          aria-label="당일 등락 다시 조회"
          title="당일 등락 다시 조회"
          className="ml-auto flex min-h-9 min-w-9 items-center justify-center rounded-full text-mute transition-colors hover:bg-canvas-soft hover:text-ink active:scale-95 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <svg xmlns="http://www.w3.org/2000/svg" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={checking ? "animate-spin" : ""}>
            <path d="M21 12a9 9 0 1 1-2.64-6.36" />
            <path d="M21 3v6h-6" />
          </svg>
        </button>
      </div>

      {/* 상태 메시지 (배너와 동일한 자동 재시도 흐름) */}
      {holdingsLoading && (holdings?.length ?? 0) === 0 && <p className="text-[13px] text-mute">보유 정보를 불러오는 중…</p>}
      {!holdingsLoading && holdingsError && (
        <p className="text-[13px] text-mute">{holdingsErrorText(rateLimited, autoTries < MAX_AUTO_RELOADS)}</p>
      )}
      {!holdingsLoading && !holdingsError && holdings && holdings.length === 0 && (
        <p className="text-[13px] text-mute">
          {autoTries < MAX_AUTO_RELOADS ? "보유 정보를 불러오는 중… 자동으로 다시 시도합니다." : "보유한 해외주식이 없습니다."}
        </p>
      )}
      {checkError && (
        <p className="text-[13px] text-mute">
          {checkError}
          {quoteAutoTries < MAX_AUTO_RELOADS && " 자동으로 다시 시도 중…"}
        </p>
      )}

      {holdings && holdings.length > 0 && quotes && (
        flagged.length === 0 ? (
          <p className="text-[13px] text-body">
            오늘 ±{threshold}% 넘게 움직인 보유 종목이 없습니다.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-canvas-soft">
            {flagged.map(({ h, q }) => {
              const chg = q?.changePct as number;
              return (
                <li key={h.ticker} className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0 md:flex-row md:items-center md:gap-4">
                  <div className="flex min-w-0 flex-1 items-baseline gap-2">
                    <span className="font-mono text-[15px] font-bold text-ink">{h.ticker}</span>
                    <span className="truncate text-[12px] text-mute">{h.name}</span>
                    <span className={`ml-auto font-mono text-[15px] font-bold md:ml-2 ${chg >= 0 ? "text-up" : "text-down"}`}>
                      {chg >= 0 ? "▲ +" : "▼ "}
                      {chg.toFixed(2)}%
                    </span>
                  </div>
                  <CopyCommand command={pulseCmd(h.ticker, chg)} size="sm" className="self-start md:self-center" />
                </li>
              );
            })}
          </ul>
        )
      )}

      {holdings && holdings.length > 0 && quotes && (
        <button
          type="button"
          onClick={() => setShowAll((v) => !v)}
          aria-expanded={showAll}
          className="self-start min-h-8 rounded-lg px-2 text-[12px] text-mute transition-colors hover:bg-canvas-soft hover:text-ink"
        >
          {showAll ? "전체 접기" : `전체 ${holdings.length}종목 당일 등락 보기`}
        </button>
      )}

      {showAll && holdings && (
        <table className="w-full text-[13px]">
          <tbody>
            {rows.map(({ h, q }) => {
              const chg = q?.changePct ?? null;
              return (
                <tr key={h.ticker} className="border-t border-canvas-soft">
                  <td className="py-2 font-mono text-ink">{h.ticker}</td>
                  <td className="py-2 text-mute">{h.name}</td>
                  {/* 현재가는 토스 보유값 — 위 보유 카드와 같은 소스(값이 어긋나지 않게). 당일 %만 Yahoo. */}
                  <td className="py-2 text-right font-mono text-body">{fmtUsd(h.currentPrice)}</td>
                  <td className="py-2 text-right font-mono">
                    {chg != null ? (
                      <span className={chg >= 0 ? "text-up" : "text-down"}>
                        {chg >= 0 ? "▲ +" : "▼ "}
                        {chg.toFixed(2)}%
                      </span>
                    ) : (
                      <span className="text-mute">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}

// ─── 트랙레코드 (TASK-38 Phase 3) ────────────────────────────────────────────
// 콜 원장(data/calls.jsonl)을 외부 실측(Yahoo)으로 채점한 결과를 보여준다.
// 자기신고가 아닌 외부 대조 — 시스템이 체계적으로 틀리는지 드러내는 장치.

// 콜 라벨은 '예측'을 가리킨다 — buy=오를 것, keep=들고 가도 될 것, hold=진입가로 내려올 것,
// avoid=내릴 것. keep(이미 보유)과 hold(미보유·대기)는 정반대를 예측하므로 라벨도 분리한다.
// (원장은 매매 기록이 아니라 판단 기록이다. 실보유는 포트폴리오 탭/토스 연동 소관.)
