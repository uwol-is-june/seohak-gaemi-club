"use client";
import { readJsonSafe } from "@/lib/fetch-json";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ScoredCall, CallStatus, CallType } from "@/lib/calls";
import { CALL_LABEL } from "@/lib/report-helpers";
import {
  groupTheses, groupGoal, goalGapKey, chaseBreaches, isExcluded, lowHealthStreak, holdingAction,
  LOW_HEALTH_MAX, LOW_HEALTH_STREAK, type ThesisGroup, type RefreshFlag, type HoldingAction,
} from "@/lib/thesis-groups";
import { parseTranches, pricedTranches } from "@/lib/tranche";
import type { Holding } from "@/lib/toss";
import { holdingsCache, hydratePortfolioCache, commitHoldings, fetchHoldingsShared } from "@/lib/portfolio-cache";
import { CopyCommand, Delta, StatusChip } from "./primitives";
import type { ActiveDeferral } from "@/lib/deferrals";
import { fmtCap, liveMetrics, PE_ZONE_LABEL, type FundamentalsCache } from "@/lib/live-metrics";
import { alertsByTicker, alertTitle, topSeverity, type AlertSnapshot, type MetricAlert } from "@/lib/alerts";
import { reviewHoldings, type TickerReview } from "@/lib/holdings-review";
import type { EarningsInfo } from "@/lib/earnings-day";
import type { ReportFile } from "@/lib/reports-store";
import { LadderChart } from "./LadderChart";
import { PriceHistoryChart } from "./track-record/PriceHistoryChart";
import { ReportModal } from "./ReportModal";

// 트랙레코드 = **추적 대시보드**(TASK-97).
//
// 예전 이 화면은 '판단의 기록부'였다 — 콜 원장을 표로 펴고 채점(적중/빗나감)을 붙였다.
// 지금 주인공은 과거 판단이 아니라 **"어느 가격에 · 얼마씩 · 지금 어디까지 왔나"** 다:
//   · 콜 종류·콜 시점·시점가 열은 화면에서 뺐다(원장에는 그대로 기록된다 —
//     priceAtCall 은 채점의 유일한 기준이고 tools/score_calls.py 와 규칙을 공유한다).
//   · 분할 진입 래더를 텍스트가 아니라 가격 축 그림으로 그린다(LadderChart).
//   · 종목당 최신 콜 1건으로 접지 않고, **살아있는 논제를 전부 나란히** 세운다.
//     서로 어긋나면 무엇이 갈리는지 배너로 드러낸다(lib/thesis-groups).
//
// 카드는 **기본 접힘**이다(TASK-105). 추적 종목이 10개를 넘으면 전부 펼친 화면은
// 스크롤만 길어져서 "어느 종목이 진입가에 가까운가"를 오히려 못 찾는다. 접힌 줄에도
// 현재가·전일 대비·진입까지 거리는 남긴다 — 그게 접은 채로 훑는 목적이다.
//
// 펼친 카드는 **래더 + 숫자 표**까지다(TASK-108). 2단 토글('상세')과 '이전 논제 n건'은
// 없앴다 — 화면에서 세 번을 눌러야 숫자가 나오면 추적을 안 하게 되고, 가정·레드라인·
// 판단 근거 산문은 보고서 원문(클릭하면 모달)이 정본이라 카드에서 요약할 이유가 없다.
// 대신 **갱신이 필요한 스킬**을 접힌 줄에서 바로 띄운다 — 충돌을 봐도 "그래서 뭘 돌려야
// 하나"를 모르면 화면이 일을 끝내주지 못한다(lib/thesis-groups detectRefresh).
//
// 🔴 **모든 종목 카드가 같은 골격이다**(TASK-110). 화면의 유일한 용도가 종목 간 비교인데
// 카드마다 폭(충돌이면 2열)·논제 열 수(1~3열)·표시 항목(있는 값만 칩으로)이 달라서
// 나란히 놓고 읽을 수가 없었다. 규칙 셋으로 고정했다:
//   1) 카드 폭은 언제나 1열. 논제가 2건 이상이면 펼친 안에서만 **2열로 나란히**(TASK-166).
//   2) 접힌 줄은 **컬럼 고정** — 매수가 · 현재가 · 매수까지 · 건강도 · 처방
//      (TASK-163 → 2026-11-24: 다음 매수가·목표가 칸 제거, 보유 처방 칸 추가).
//      값이 없으면 칸을 지우지 않고 '미보유' · '—' · '□'로 남긴다.
//   3) 펼친 논제는 **2×3 숫자 표 고정** — 콜 시점 대비 한 줄 · 벤치마크 대비 한 줄.
//      호라이즌은 '경과' 칸 보조줄이라 결측이 □ 로 드러난다. 안 보이는 결측은 영원히 안 채워진다.
//      (티어·체결확률은 화면에서 뺐다 — TASK-159. 원장 필드·record_call 게이트·bandDrift 의
//       요구 MOS 판정은 그대로다. 숫자는 논제 파일과 원장에 있다.)

import {
  STATUS_STYLE, BAND_META, NL, TRANCHE_HOWTO, moveColor, fmtPrice,
  groupHealthDated, healthNotApplicable, healthTone, initials, callHealth,
} from "./track-record/meta";

// 표시 축 — '실제 들고 있는 것'과 '아직 안 산 것'은 읽는 목적이 다르다.
// 보유는 "지금 어떻게 되고 있나", 관찰은 "언제 살 수 있나"(진입 래더까지 거리).
// 추격 금지 = 미보유 + 현재가가 추격 금지선을 넘음(카드의 노란 점). 지금은 어떤 차수도
// 집행하지 않으니 관찰 목록에서 뺀다. 보유 종목은 넘어도 '보유 종목'에 남는다 — 실제로 돈이
// 들어가 있으면 그게 먼저다.
// 제외 = 미보유 + 살아있는 판단이 전부 회피(avoid) — 검토 대상에서 뺀 관찰 논제(TASK-192).
// '전체'에서도 빠진다(평소 목록은 살아있는 논제만). 보유 종목은 avoid 여도 제외하지 않는다 —
// 숨기면 돈이 걸린 위험이 안 보이게 된다(대신 '재평가 필요' 칩을 단다).
type Axis = "all" | "held" | "watch" | "chase" | "excluded";

// 정렬 축. 라벨은 "무엇을 기준으로 세로로 읽을 것인가"를 그대로 말한다.
type SortKey = "gap" | "health" | "ticker";

// (상태 필터 '조건 대기'·'차수 미분할'은 뺐다 — TASK-165. 조건·래더 결측은 펼친 래더가 보여준다.)
const SORT_LABEL: Record<SortKey, string> = {
  gap: "매수까지 가까운 순",
  health: "건강도 낮은 순",
  ticker: "티커순",
};

const DISABLED_AXIS_HINT = "보유 정보를 불러오지 못해 축을 나눌 수 없습니다.";

// 🔴 헤더와 행이 **같은 그리드 템플릿**을 써야 컬럼이 맞는다.
// 한쪽만 고치면 조용히 어긋나므로 상수 하나에서 온다.
const ROW_GRID =
  "grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 md:grid-cols-[56px_minmax(0,1fr)_112px_100px_120px_60px_88px]";

// refreshKey: 상단바 새로고침·창 복귀 시 HomeView 가 올린다(TASK-168). 바뀌면 원장을 다시 채점한다.
export function TrackRecordView({ refreshKey = 0 }: { refreshKey?: number } = {}) {
  const [calls, setCalls] = useState<ScoredCall[] | null>(null);
  // 실행 보류 메모(tools/record_deferral.py) — "왜 아직 안 돌렸나". 종목당 최대 1건.
  const [deferrals, setDeferrals] = useState<Map<string, ActiveDeferral>>(new Map());
  // 지표 감시 경보(tools/watch_metrics.py · TASK-198) — 가격·공시 사건과 권장 스킬. 판정은 감시기가 한다.
  const [alertSnap, setAlertSnap] = useState<AlertSnapshot | null>(null);
  const alertMap = useMemo(() => alertsByTicker(alertSnap?.alerts ?? []), [alertSnap]);
  // 실적 지표 캐시(TASK-199) — 실시간 밸류에이션의 분모. 티커 → 캐시.
  const [fundamentals, setFundamentals] = useState<Record<string, FundamentalsCache>>({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [modalPath, setModalPath] = useState<string | null>(null);
  // 매수가는 콜(예측)이 아니라 실제 진입가라 원장에 없다 — 포트폴리오(토스)에서 붙인다.
  // 실패해도 화면 본체는 그대로 유효하므로 조용히 무시하고 매수가만 비운다.
  const [holdings, setHoldings] = useState<Holding[] | null>(holdingsCache);
  const [axis, setAxis] = useState<Axis>("all");
  // 🔴 이 화면을 보는 목적은 "어느 종목이 집행에 가까운가"다(TASK-137).
  //    기본 정렬이 그 질문을 답해야 한다 — 보유 여부로만 묶으면 10종목에서
  //    가까운 것이 목록 한가운데 묻힌다.
  const [sort, setSort] = useState<SortKey>("gap");
  // 펼친 종목 집합은 부모가 쥔다 — '모두 펼치기'가 카드 내부 상태로는 불가능하다.
  const [openTickers, setOpenTickers] = useState<Set<string>>(new Set());

  const load = useCallback(() => {
    setLoading(true);
    setError(null);
    fetch("/api/calls")
      .then(readJsonSafe)
      .then((d) => {
        if (d.error) setError(d.error);
        else {
          setCalls(Array.isArray(d.calls) ? d.calls : []);
          const defs: ActiveDeferral[] = Array.isArray(d.deferrals) ? d.deferrals : [];
          setDeferrals(new Map(defs.map((x) => [x.ticker, x])));
          setAlertSnap(d.alerts && Array.isArray(d.alerts.alerts) ? (d.alerts as AlertSnapshot) : null);
          setFundamentals(d.fundamentals && typeof d.fundamentals === "object" ? d.fundamentals : {});
        }
      })
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshKey]);

  // 경보 '확인' — /news-pulse 처럼 콜을 남기지 않는 스킬을 돌린 뒤 누른다(2026-12-02).
  // 저장 후 다시 불러와 서버가 거른 목록을 그대로 쓴다(화면만 지우면 새로고침 때 되살아난다).
  const ackAlert = useCallback(
    async (id: string) => {
      try {
        const r = await fetch("/api/alerts/ack", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id }),
        });
        if (r.ok) load();
      } catch {
        // 실패하면 경보가 그대로 남는다 — 다음에 다시 누르면 된다
      }
    },
    [load]
  );

  // localStorage 캐시 복원은 마운트 후에만 — 렌더 중 복원하면 서버 HTML과 어긋나
  // 하이드레이션이 깨진다(HoldingsBanner와 같은 규칙).
  useEffect(() => {
    hydratePortfolioCache();
    if (holdingsCache && holdingsCache.length > 0) setHoldings(holdingsCache);
    fetchHoldingsShared()
      .then((d) => commitHoldings(Array.isArray(d.holdings) ? d.holdings : [], setHoldings))
      .catch(() => {
        // 보유 조회 실패는 매수가만 비울 뿐 추적 화면 본체와 무관하다.
      });
  }, []);

  const avgPriceByTicker = useMemo(() => {
    const m: Record<string, number> = {};
    for (const h of holdings ?? []) {
      if (typeof h.avgPrice === "number" && h.avgPrice > 0) m[h.ticker.toUpperCase()] = h.avgPrice;
    }
    return m;
  }, [holdings]);

  // 보유 판정은 **포트폴리오 보유 목록**으로만 한다 — 콜 종류(keep/buy)로 추론하지 않는다.
  // buy 콜은 "지금 사도 좋다"는 분석 결론일 뿐 사용자가 샀다는 뜻이 아니기 때문이다
  // (CLAUDE.md '보유 상태의 기본값은 항상 미보유·관망'과 같은 규칙).
  const heldTickers = useMemo(
    () => new Set((holdings ?? []).map((h) => h.ticker.trim().toUpperCase())),
    [holdings]
  );

  // 종목 → 축. 보유가 최우선(추격 금지선을 넘어도 · 회피여도 보유면 보유), 그다음 제외, 추격 금지선 초과 여부.
  const axisOf = useCallback(
    (g: ThesisGroup): Exclude<Axis, "all"> =>
      heldTickers.has(g.ticker)
        ? "held"
        : isExcluded(g)
          ? "excluded"
          : chaseBreaches(g).length > 0
            ? "chase"
            : "watch",
    [heldTickers]
  );

  // 종목별 논제 묶음 — 스킬별 최신 1건 중 살아있는 것들이 함께 온다.
  const groups = useMemo(() => groupTheses(calls ?? []), [calls]);

  const holdingsReady = holdings != null && holdings.length > 0;

  // '오늘 할 일'의 점검 항목 — 옛 상단바 '보유 점검' 모달의 판정(lib/holdings-review)을 그대로 쓴다
  // (2026-12-07 모달 폐지 · 할 일 한 곳으로). 보고서 목록은 실적 점검·논제 파일 유무 판정용,
  // 실적일은 보유 종목만 외부 조회한다. 실패하면 해당 규칙만 빠진다.
  const [reportFiles, setReportFiles] = useState<ReportFile[]>([]);
  const [earnings, setEarnings] = useState<Record<string, EarningsInfo>>({});
  useEffect(() => {
    fetch("/api/reports", { cache: "no-store" })
      .then(readJsonSafe)
      .then((d) => setReportFiles(Array.isArray(d?.files) ? d.files : []))
      .catch(() => {});
  }, [refreshKey]);
  const heldKey = useMemo(() => Array.from(heldTickers).sort().join(","), [heldTickers]);
  useEffect(() => {
    if (!heldKey) return;
    fetch(`/api/earnings-calendar?tickers=${encodeURIComponent(heldKey)}`)
      .then(readJsonSafe)
      .then((e) => {
        const m: Record<string, EarningsInfo> = {};
        for (const x of (Array.isArray(e?.earnings) ? e.earnings : []) as EarningsInfo[]) {
          if (x && typeof x.ticker === "string") m[x.ticker.toUpperCase()] = x;
        }
        setEarnings(m);
      })
      .catch(() => {});
  }, [heldKey, refreshKey]);
  const reviews = useMemo<TickerReview[] | null>(
    () =>
      holdingsReady
        ? reviewHoldings({ heldTickers: Array.from(heldTickers), groups, files: reportFiles, earnings, healthOf: (c) => callHealth(c) })
        : null,
    [holdingsReady, heldTickers, groups, reportFiles, earnings]
  );

  // 표시 순서: **보유 종목이 항상 위**. 그 다음은 groupTheses 의 순서를 그대로 둔다
  // (살아있는 논제 우선 → 최근 갱신순 → 티커). 실제로 돈이 들어가 있는 종목이 스크롤
  // 아래에 묻히면, 훑어야 할 것과 지켜봐야 할 것의 우선순위가 뒤집힌다.
  const rows = useMemo(() => {
    // 보유 정보가 없으면 축을 못 가르므로 아무것도 숨기지 않는다(제외 판정도 보유 여부가 먼저다).
    const list = !holdingsReady
      ? groups
      : axis === "all"
        ? groups.filter((g) => axisOf(g) !== "excluded")
        : groups.filter((g) => axisOf(g) === axis);

    // 정렬 키를 종목당 하나 뽑는다. 값이 없는 종목은 항상 뒤로 보낸다 —
    // □(미산출)이 위에 섞이면 "가까운 순"이라는 약속이 깨진다.
    const keyOf = (g: ThesisGroup): number => {
      // 살아있는 논제가 없는 종목(resolvedOnly)은 active 가 비어 history 최신으로 폴백한다.
      const lead = g.active[0] ?? g.history[0];
      if (!lead) return Number.POSITIVE_INFINITY;
      if (sort === "ticker") return 0;
      if (sort === "health") {
        if (healthNotApplicable(g.active, g.history)) return Number.POSITIVE_INFINITY;
        const h = groupHealthDated(g.active, g.history);
        return h?.value ?? Number.POSITIVE_INFINITY;
      }
      // gap — 집행 지점까지의 거리(절대값). 접힌 줄이 보여주는 거리와 **같은 함수**에서 온다
      // (TASK-146). 집행 지점이 아닌 목표가(래더 없는 buy/keep)·미산출은 뒤로.
      return goalGapKey(g);
    };

    const sorted = [...list].sort((a, b) => {
      if (sort === "ticker") return a.ticker.localeCompare(b.ticker);
      const ka = keyOf(a);
      const kb = keyOf(b);
      if (ka !== kb) return ka - kb;
      return a.ticker.localeCompare(b.ticker);
    });

    // 보유 종목을 위로 올리는 건 '전체' 축에서만 — Array#sort 가 안정 정렬이라
    // 위에서 잡은 순서는 그대로 보존된다.
    // '전체'에서는 보유 → 관찰 → 추격 금지 순으로 세운다.
    if (axis !== "all") return sorted;
    const rank: Record<Exclude<Axis, "all">, number> = { held: 0, watch: 1, chase: 2, excluded: 3 };
    return sorted.sort((a, b) => rank[axisOf(a)] - rank[axisOf(b)]);
  }, [axis, sort, groups, axisOf, holdingsReady]);

  const toggleTicker = useCallback((t: string) => {
    setOpenTickers((prev) => {
      const next = new Set(prev);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });
  }, []);

  const allOpen = rows.length > 0 && rows.every((g) => openTickers.has(g.ticker));
  const toggleAll = () => setOpenTickers(allOpen ? new Set() : new Set(rows.map((g) => g.ticker)));

  const countOf = (a: Exclude<Axis, "all">) => (holdingsReady ? groups.filter((g) => axisOf(g) === a).length : null);
  const AXES: { id: Axis; label: string; count: number | null }[] = [
    { id: "all", label: "전체", count: holdingsReady ? groups.length - (countOf("excluded") ?? 0) : groups.length },
    {
      id: "held",
      label: "보유 종목",
      count: holdingsReady ? groups.filter((g) => axisOf(g) === "held").length : null,
    },
    {
      id: "watch",
      label: "관찰 논제",
      count: holdingsReady ? groups.filter((g) => axisOf(g) === "watch").length : null,
    },
    {
      id: "chase",
      label: "추격 금지",
      count: holdingsReady ? groups.filter((g) => axisOf(g) === "chase").length : null,
    },
    { id: "excluded", label: "제외", count: countOf("excluded") },
  ];

  return (
    <div>
      {loading && !calls && <p className="text-xs text-mute">불러오는 중...</p>}

      {error && (
        <div className="flex items-center gap-3 text-xs mb-4">
          <span className="text-danger">트랙레코드를 불러오지 못했습니다.</span>
          <button
            onClick={load}
            className="px-3 py-1 rounded-full border border-hairline text-body hover:text-ink hover:bg-canvas-soft transition-colors active:scale-95"
          >
            다시 시도
          </button>
        </div>
      )}

      {calls && calls.length === 0 && !error && (
        <div className="rounded-xl border border-dashed border-hairline bg-canvas-card px-5 py-8 text-center">
          <p className="text-sm text-body">아직 기록된 논제가 없습니다.</p>
          <p className="mt-1.5 text-xs text-mute leading-relaxed">
            <code className="font-mono text-breeze">/investment-checklist</code>,{" "}
            <code className="font-mono text-breeze">/investment-team</code>,{" "}
            <code className="font-mono text-breeze">/thesis-tracker</code>가 판정을 낼 때 콜이
            원장(<code className="font-mono">data/calls.jsonl</code>)에 기록되어 여기 나타납니다.
          </p>
        </div>
      )}

      {calls && calls.length > 0 && (
        <>
          {/* 🔴 이 화면의 첫 질문은 "오늘 뭘 해야 하나"다(2026-12-02 UX 정리). 카드를 하나씩 펼치지
              않아도 전 종목의 할 일(경보·갱신·실행 시점)이 맨 위에 모인다. 종목명을 누르면 그 카드가 열린다. */}
          <TodayPanel
            groups={groups.filter((g) => !holdingsReady || axisOf(g) !== "excluded")}
            reviews={reviews}
            alertMap={alertMap}
            deferrals={deferrals}
            snap={alertSnap}
            onAck={ackAlert}
            onOpen={(t) => {
              setOpenTickers((prev) => new Set(prev).add(t));
              requestAnimationFrame(() =>
                document.getElementById(`tr-card-${t}`)?.scrollIntoView({ behavior: "smooth", block: "start" })
              );
            }}
          />

          {/* 대상 축 탭 + 일괄 펼치기 — 한 줄. 실적 캘린더의 축 탭과 같은 어휘·모양. */}
          <div className="mb-3 flex items-center justify-between gap-3 flex-wrap">
            <div
              role="group"
              aria-label="추적 대상"
              className="inline-flex rounded-full bg-canvas-soft p-0.5"
            >
              {AXES.map((a) => {
                const active = axis === a.id;
                const disabled = a.id !== "all" && !holdingsReady;
                return (
                  <button
                    key={a.id}
                    onClick={() => !disabled && setAxis(a.id)}
                    aria-pressed={active}
                    disabled={disabled}
                    title={disabled ? DISABLED_AXIS_HINT : undefined}
                    className={`flex items-center gap-1.5 rounded-full px-3 py-1 text-[11px] font-medium transition-colors active:scale-95 ${
                      active ? "bg-ink text-canvas" : "text-mute hover:text-ink"
                    } ${disabled ? "opacity-40 cursor-not-allowed" : ""}`}
                  >
                    {a.label}
                    {a.count != null && (
                      <span className={active ? "text-canvas/60" : "text-mute/70"}>{a.count}</span>
                    )}
                  </button>
                );
              })}
            </div>

            <div className="flex items-center gap-2">
              {/* 정렬 — 이 화면의 목적("어느 종목이 집행에 가까운가")을 사용자가 바꿀 수 있게. */}
              <label htmlFor="tr-sort" className="eyebrow text-[11px]">
                정렬
              </label>
              <select
                id="tr-sort"
                value={sort}
                onChange={(e) => setSort(e.target.value as SortKey)}
                className="min-h-9 cursor-pointer rounded-full bg-canvas-soft px-3 text-[11px] font-medium text-body outline-none hover:text-ink"
              >
                {(Object.keys(SORT_LABEL) as SortKey[]).map((k) => (
                  <option key={k} value={k} className="bg-canvas-card text-body">
                    {SORT_LABEL[k]}
                  </option>
                ))}
              </select>
              {rows.length > 0 && (
                <button
                  onClick={toggleAll}
                  className="min-h-9 rounded-full border border-hairline px-3 text-[11px] text-mute hover:text-ink hover:bg-canvas-soft transition-colors active:scale-95"
                >
                  {allOpen ? "모두 접기" : "모두 펼치기"}
                </button>
              )}
            </div>
          </div>

          {!holdingsReady && (
            <p className="mb-3 text-[11px] text-warn">
              보유 정보를 불러오지 못해 <span className="text-body">보유·관찰 분리가 비활성</span>입니다 — 전체만
              표시합니다.
            </p>
          )}

          {rows.length === 0 ? (
            <div className="rounded-xl border border-dashed border-hairline bg-canvas-card px-5 py-8 text-center text-xs text-mute">
              {axis === "held"
                ? "보유 종목 중 논제가 기록된 것이 없습니다."
                : axis === "chase"
                  ? "추격 금지선을 넘은 관찰 종목이 없습니다."
                  : axis === "excluded"
                    ? "제외한 관찰 논제가 없습니다."
                    : "관찰 논제가 없습니다."}
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-3 items-start">
              {/* 🔴 1열 고정. 2열로 깔면 좌우 카드의 컬럼 x 위치가 달라져 세로 비교가 깨진다. */}
              {/* 컬럼 헤더 — 행마다 라벨을 반복하지 않기 위해 한 줄로 뽑는다.
                  카드의 p-4 와 같은 좌우 여백(px-4)을 줘야 컬럼이 행과 맞는다. */}
              <div className={`${ROW_GRID} hidden px-4 pb-1 md:grid`} aria-hidden="true">
                <span />
                <span className="eyebrow text-[11.5px]">종목</span>
                <span className="eyebrow text-[11.5px]">매수가</span>
                <span className="eyebrow text-right text-[11.5px]">현재가</span>
                <span className="eyebrow text-right text-[11.5px]">매수까지</span>
                <span className="eyebrow text-right text-[11.5px]">건강도</span>
                <span className="eyebrow text-right text-[11.5px]">처방</span>
              </div>
              {rows.map((g) => (
                <TickerCard
                  key={g.ticker}
                  group={g}
                  held={heldTickers.has(g.ticker)}
                  excluded={holdingsReady && axisOf(g) === "excluded"}
                  avgPrice={avgPriceByTicker[g.ticker] ?? null}
                  deferral={deferrals.get(g.ticker) ?? null}
                  alerts={alertMap.get(g.ticker) ?? []}
                  fundamentals={fundamentals[g.ticker] ?? null}
                  onAck={ackAlert}
                  open={openTickers.has(g.ticker)}
                  onToggle={() => toggleTicker(g.ticker)}
                  onOpenReport={setModalPath}
                />
              ))}
            </div>
          )}
        </>
      )}

      {modalPath && <ReportModal path={modalPath} onClose={() => setModalPath(null)} />}
    </div>
  );
}

// ── 종목 카드 ─────────────────────────────────────────────────────────────
// 카드 하나 = 종목 하나. **골격은 모든 종목이 같다**(파일 머리의 TASK-110 규칙 셋).
// 값이 없는 칸은 지우지 않고 □ 로 남긴다 — 빈칸은 화면의 결함이 아니라 원장의 결함이고,
// 보여야 채워진다(실측 2026-09-22: 살아있는 논제 16건 중 래더 7건).
function TickerCard({
  group,
  held,
  excluded,
  avgPrice,
  deferral,
  alerts,
  fundamentals,
  onAck,
  open,
  onToggle,
  onOpenReport,
}: {
  group: ThesisGroup;
  held: boolean;
  excluded: boolean;
  avgPrice: number | null;
  deferral: ActiveDeferral | null;
  alerts: MetricAlert[];
  fundamentals: FundamentalsCache | null;
  onAck: (id: string) => void;
  open: boolean;
  onToggle: () => void;
  onOpenReport: (path: string) => void;
}) {
  const conflict = group.conflict;
  const refresh = group.refresh;
  const refreshBySkill = useMemo(() => new Map(refresh.map((f) => [f.skill, f])), [refresh]);

  // 가격 정보는 종목 축이라 논제와 무관하게 하나다 — 대표(최신) 논제에서 가져온다.
  const lead = group.active[0];
  const priceNow = lead?.priceNow ?? null;
  const dayChange = lead?.dayChange ?? null;
  const dayChangePct = lead?.dayChangePct ?? null;
  // 실제 손익 = 현재가 vs 평단가. 콜의 수익률(시점가 기준)과는 다른 축이다.
  const plPct = avgPrice != null && priceNow != null ? ((priceNow - avgPrice) / avgPrice) * 100 : null;

  // 🔴 가격은 **세 칸으로 나눈다**(TASK-163) — 매수가(산 가격) · 다음 매수가(더 살 가격) ·
  // 목표가(올라가야 할 가격). 예전엔 '집행가' 한 칸에 진입가·증액가·목표가가 섞여 방향이
  // 반대인 숫자가 같은 자리에 떴다("안 샀는데 집행가가 있다"는 혼동의 원인).
  // 다음 매수가는 lib/thesis-groups.ts groupGoal — '가까운 순' 정렬(goalGapKey)과 공용이다(TASK-146).
  const goal = useMemo(() => groupGoal(group), [group]);

  const gapPct =
    goal != null && priceNow != null && priceNow > 0 ? ((goal.price - priceNow) / priceNow) * 100 : null;
  // 다음 매수가는 항상 내려와야 닿는 지점이라 gap ≥ 0 이면 도달.
  // 🔴 추격 금지선 위면 도달보다 먼저 '추격 금지'다 — 어떤 차수도 활성이 아니다(보유 종목 증액 포함).
  const blocked = goal?.blocked === true;
  const reached = !blocked && gapPct != null && gapPct >= 0;
  const blockedTitle =
    blocked && goal?.chaseLine != null
      ? `${goal.skill} 추격 금지선 ${fmtPrice(goal.chaseLine)} 초과 — 어떤 차수도 집행하지 않는다 (다음 ${goal.kind === "add" ? "증액" : "진입"}가 ${fmtPrice(goal.price)})`
      : undefined;
  // (거리 막대(TASK-135)와 '조건부 N/M' 칩은 뺐다 — TASK-161·162. 정렬 '매수까지 가까운 순'이
  //  비교를, 펼친 래더가 조건 정보를 맡는다.)

  // 🔴 살아있는 논제에 건강도가 없으면 지나간 콜까지 뒤진다(날짜를 달고).
  // 예전 코드는 `active.length > 0 ? active : history` 였는데 **active 는 비는 일이 없어**
  // (채점이 다 끝나도 최신 1건을 남긴다) history 가 실제로 조회된 적이 없었다.
  // avoid(논제 없음)는 옛 값으로 폴백하지 않고 '해당 없음'으로 끝낸다 — healthNotApplicable 참조.
  const healthNA = healthNotApplicable(group.active, group.history);
  const healthAt = healthNA ? null : groupHealthDated(group.active, group.history);
  const health = healthAt?.value ?? null;
  // 보유 처방(2026-11-24) — 건강도 × 현재가 vs 내재가치. 미보유면 null('—').
  const action = useMemo(() => holdingAction(group, held, healthNA ? null : health), [group, held, health, healthNA]);

  // 건강도 저하 연속(TASK-192) — 관찰이면 '제외 후보', 보유면 '재평가 필요'.
  // 같은 조건이라도 처방이 반대다: 관찰은 avoid 를 남기고 빼면 끝이지만, 보유는 실제 돈이 걸려
  // 있어 숨기지 않고 재평가(새 내재가치 vs 현재가 → 보유·감량·매도)를 요구한다.
  // 이미 제외된 종목은 avoid 라 건강도를 잴 논제가 없다 — 띄우지 않는다.
  const lowStreak = useMemo(
    () => (excluded ? null : lowHealthStreak(group, (c) => callHealth(c))),
    [group, excluded]
  );
  const lowStreakTitle =
    lowStreak == null
      ? undefined
      : `건강도 ${LOW_HEALTH_MAX} 이하 ${LOW_HEALTH_STREAK}회 연속 — ${lowStreak.values
          .map((v) => `${v.date} ${v.health}/10`)
          .join(" · ")}` +
        NL +
        (held
          ? "보유 종목은 빼지 않는다 — 새 내재가치와 현재가를 비교해 보유·감량·매도를 정한다."
          : "관찰 논제 제외 규칙 ③ — /thesis-tracker 로 재검토하고, 그대로면 avoid 콜을 남겨 '제외'로 옮긴다.");

  // 추격 금지선 초과 — **접힌 줄에서 바로 보여야 하는 단 하나의 경보**(TASK-113).
  // 이 선을 넘으면 어떤 차수도 활성화되지 않는다. 즉 '가격이 닿아도 사지 않는다'가
  // 되는데, 그 사실을 펼쳐야만 알 수 있으면(LadderChart 안에만 있었다) 접은 채로
  // 훑다가 오집행한다. 다만 화면 정보량이 이미 많아 **빨간 점 하나**로만 표기하고,
  // 자세한 내용은 툴팁으로 내린다.
  // 판정은 '추격 금지' 탭과 공용이다(lib/thesis-groups.ts chaseBreaches).
  const chaseBreach = useMemo(() => {
    const hits = chaseBreaches(group);
    if (hits.length === 0) return null;
    return hits.map((h) => `${h.skill} 추격금지 ${fmtPrice(h.line)} 초과 (현재 ${fmtPrice(h.priceNow)})`).join(NL);
  }, [group]);

  return (
    <div id={`tr-card-${group.ticker}`} className="scroll-mt-20 rounded-2xl bg-canvas-card">
      {/* 헤더 — 누르면 펼친다. 종목 · 상태 칩 · 현재가 · 전일 대비 */}
      <button
        onClick={onToggle}
        aria-expanded={open}
        className="group w-full rounded-xl p-4 text-left transition-colors hover:bg-canvas-soft/40"
      >
        {/* 🔴 정렬된 컬럼으로 세운다(TASK-137). 예전엔 칩과 숫자가 좌우로 흐르는 한 줄이라
            종목마다 같은 항목이 다른 x 위치에 놓였다 — 세로로 훑어 비교할 수가 없었다. */}
        <div className={ROW_GRID}>
          <span className="flex items-center gap-2">
            <span className={`text-[11px] text-mute transition-transform ${open ? "rotate-90" : ""}`}>▶</span>
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-canvas-soft text-[11px] font-bold text-body">
              {initials(group.ticker)}
            </span>
          </span>

          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="flex items-center gap-1.5">
              <span className="font-mono text-base tracking-[-0.02em] text-ink">{group.ticker}</span>
              {chaseBreach && (
                <span
                  className="inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-warn"
                  role="img"
                  aria-label="추격 금지선 초과 — 전 차수 미활성"
                  title={"추격 금지선 초과 — 전 차수 미활성. 가격이 닿아도 집행하지 않는다." + NL + chaseBreach}
                />
              )}
            </span>
            <span className="flex min-w-0 flex-nowrap items-center gap-1 overflow-hidden">
              {/* 논제 건수는 2건 이상이거나 충돌일 때만 — 거의 모든 카드에 '논제 1건'이 붙어
                  정보 없이 칩 줄만 늘렸다(2026-12-02 UX 정리). 칩 줄은 '봐야 할 것'만 싣는다. */}
              {(group.active.length > 1 || conflict) && (
                <span
                  className={`shrink-0 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium ${
                    conflict ? "bg-warn/15 text-warn" : "bg-canvas-soft text-mute"
                  }`}
                  title={conflict ? conflict.reasons.join("\n") : undefined}
                >
                  논제 {group.active.length}건{conflict ? " · 충돌" : ""}
                </span>
              )}
              {group.resolvedOnly && (
                <span
                  className="shrink-0 whitespace-nowrap rounded-full bg-canvas-soft px-2 py-0.5 text-[11px] text-mute"
                  title="살아있는 논제가 없습니다 — 채점이 끝난 마지막 판단만 남겨둡니다."
                >
                  종료
                </span>
              )}
              {lowStreak && (
                <span
                  className="shrink-0 whitespace-nowrap rounded-full bg-danger/15 px-2 py-0.5 text-[11px] font-medium text-danger"
                  title={lowStreakTitle}
                >
                  {held ? "재평가 필요" : "제외 후보"}
                </span>
              )}
              {alerts.length > 0 && (
                <StatusChip
                  tone={topSeverity(alerts) === "high" ? "danger" : "warn"}
                  size="sm"
                  dot
                  title={alertTitle(alerts)}
                  className="whitespace-nowrap py-0.5 text-[11px]"
                >
                  경보{alerts.length > 1 ? ` ${alerts.length}` : ""}
                </StatusChip>
              )}
              {deferral && (
                <StatusChip
                  tone={deferral.due ? "info" : "warn"}
                  size="sm"
                  dot
                  title={deferralTitle(deferral)}
                  className="whitespace-nowrap py-0.5 text-[11px]"
                >
                  {deferral.due ? "실행 시점" : `보류 ~${(deferral.runAfter ?? "").slice(5)}`}
                </StatusChip>
              )}
              {refresh.length > 0 && (
                <span
                  className="shrink-0 whitespace-nowrap rounded-full bg-twilight/20 px-2 py-0.5 text-[11px] font-medium text-twilight"
                  title={refresh.map((f) => `${f.skill} — ${f.reasons.join(" · ")}`).join("\n")}
                >
                  갱신 필요{refresh.length > 1 ? ` ${refresh.length}` : ""}
                </span>
              )}
            </span>
          </span>

          {/* 매수가 — 토스 평단가. 없으면 '미보유'(칸을 지우지 않는다 · TASK-110 규칙 2). */}
          <span className="hidden min-w-0 md:block">
            {avgPrice != null ? (
              <>
                <span className="block font-mono text-[12.5px] text-body">{fmtPrice(avgPrice)}</span>
                {plPct != null && (
                  <span className={`block font-mono text-[11.5px] ${moveColor(plPct)}`}>
                    {plPct >= 0 ? "+" : ""}
                    {plPct.toFixed(1)}%
                  </span>
                )}
              </>
            ) : (
              <span className="font-mono text-[11px] text-mute">미보유</span>
            )}
          </span>

          <span className="flex flex-col items-end gap-0.5">
            <span className="font-mono text-[15px] tracking-[-0.02em] text-ink">
              {priceNow != null ? fmtPrice(priceNow) : "—"}
            </span>
            {dayChangePct != null ? (
              <Delta value={dayChangePct} size="sm" bold={false} />
            ) : (
              <span className="font-mono text-[10.5px] text-mute">—</span>
            )}
          </span>

          {/* 매수까지 — 다음 매수가까지 **얼마나 더 떨어져야 하나**를 문장으로(TASK-160).
              부호 있는 Delta(`-12.3%` + 색)는 등락률처럼 읽혀 한 번 해석을 거쳐야 했다. */}
          <span className="hidden flex-col items-end gap-1 md:flex">
            {goal == null || gapPct == null ? (
              <span
                className="font-mono text-[12px] text-mute"
                title="진입·증액 래더가 없어 다음 매수가를 산출할 수 없습니다."
              >
                —
              </span>
            ) : blocked ? (
              <span className="text-[13px] font-bold text-warn" title={blockedTitle}>추격 금지</span>
            ) : reached ? (
              <span className="text-[15px] font-bold text-success">도달</span>
            ) : (
              <GapText pct={gapPct} size="lg" />
            )}
          </span>

          <span className="hidden min-w-0 text-right md:block">
            <span
              className={`font-mono text-[13px] ${healthTone(health)}`}
              title={
                healthNA
                  ? `해당 없음 — 최신 콜이 회피(avoid)라 건강도를 잴 논제가 없습니다.`
                  : health == null
                  ? `콜 기록에 건강도가 없습니다.${NL}기록: python3 tools/record_call.py --health N${NL}(정본은 reports/track-record.md 의 건강도 열)`
                  : healthAt?.stale
                    ? `${healthAt.date} 콜에 기록된 값입니다 — 가장 최근 콜은 건강도를 적지 않았습니다.${NL}그 사이 달라졌을 수 있으니 reports/track-record.md 를 확인하세요.`
                    : undefined
              }
            >
              {healthNA ? <span className="text-[10.5px]">해당 없음</span> : health != null ? `${health}/10` : "□"}
            </span>
            {/* 🔴 낡은 값은 날짜 없이 보여주면 안 된다 — 오늘 값으로 읽힌다. */}
            {healthAt?.stale && healthAt.date && (
              <span className="block font-mono text-[10.5px] leading-tight text-mute">
                {healthAt.date.slice(5)}
              </span>
            )}
          </span>

          {/* 처방 — 보유 종목만. 관찰 논제의 같은 개념은 '제외' 탭이다. */}
          <span className="hidden min-w-0 justify-end md:flex">
            <ActionBadge action={action} />
          </span>
        </div>

        {/* 보조 줄 — **좁은 화면(md 미만)에서만**. 위 컬럼이 접히므로 매수가·매수까지를 여기서 진다.
            md 이상에서는 모든 값이 컬럼에 있어 이 줄을 없앤다(행 높이 축소 · TASK-162). */}
        <div className="mt-2.5 flex items-center gap-2.5 text-[11px] md:hidden">
          <span className="shrink-0 font-mono text-[11.5px] text-mute">
            {avgPrice != null ? `매수 ${fmtPrice(avgPrice)}` : "미보유"}
          </span>
          {action && <ActionBadge action={action} />}
          <span className="flex-1" />
          <span className="flex items-center gap-2">
            <span className="eyebrow shrink-0 text-[11px]">{goal?.kind === "add" ? "증액까지" : "매수까지"}</span>
            {goal == null || gapPct == null ? (
              <span className="font-mono text-mute">—</span>
            ) : blocked ? (
              <span className="font-bold text-warn" title={blockedTitle}>추격 금지</span>
            ) : reached ? (
              <span className="font-bold text-success">도달</span>
            ) : (
              <GapText pct={gapPct} size="sm" />
            )}
          </span>
        </div>
      </button>

      {open && (
        <div className="px-4 pb-4">
          {/* 충돌 배너('무엇이 갈리는지')와 갱신 배너('무엇을 다시 돌려야 하는지')는
              서로 다른 축이라 **가로로 나란히** 둔다. 위아래로 쌓으면 카드 폭의 절반을
              비운 채 세로 두 칸을 먹었다. 한쪽만 있으면 flex-1 이 폭을 전부 가져가므로
              단독일 때 모양은 예전과 같다. md 미만에서는 다시 세로로 접힌다. */}
          {/* 실행 보류 — 옛 사유보다 먼저 읽혀야 한다. 갱신 배너가 함께 떠도 "왜 아직 안 돌렸나"를 답한다. */}
          {/* 🔴 펼친 카드의 순서 = 읽는 순서(2026-12-02 UX 정리):
              ① 지금 할 일(경보·갱신·보류·충돌을 한 목록으로 — 각 항목에 복사 가능한 명령)
              ② 핵심 숫자 3칸(나머지는 '더보기') ③ 논제·래더 ④ 주가 차트(접힘).
              근거 산문·조건 목록은 보고서가 정본이다 — 화면은 판단에 필요한 것만 둔다. */}
          <TodoPanel
            ticker={group.ticker}
            alerts={alerts}
            refresh={refresh}
            deferral={deferral}
            conflict={conflict}
            onAck={onAck}
          />
          <LiveValuation f={fundamentals} price={priceNow} fairValue={lead?.target?.fairValue ?? null} />

          {/* 논제 — 1건이면 카드 폭 전체, **2건 이상이면 2열로 나란히**(TASK-166).
              세로로만 쌓으면 같은 종목의 두 논제를 위아래로 스크롤하며 맞춰봐야 했다.
              3건 이상은 2열로 래핑하고, md 미만에서는 다시 세로로 쌓는다. */}
          <div className={`mt-3 grid grid-cols-1 ${group.active.length > 1 ? "md:grid-cols-2" : ""}`}>
            {group.active.map((c, i) => (
              <div
                key={c.id}
                className={[
                  "min-w-0",
                  // 모바일(세로): 둘째부터 위 구분선 · 데스크톱(2열): 첫 줄 이후만 위 구분선, 오른쪽 열은 왼쪽 구분선.
                  i > 0 ? "mt-4 border-t border-hairline pt-4" : "",
                  i === 1 ? "md:mt-0 md:border-t-0 md:pt-0" : "",
                  i % 2 === 1 ? "md:border-l md:border-hairline md:pl-4" : "md:pr-4",
                ].join(" ")}
              >
                <ThesisBlock
                  call={c}
                  avgPrice={avgPrice}
                  onOpenReport={onOpenReport}
                  refresh={refreshBySkill.get(c.skill) ?? null}
                />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ── 오늘 할 일 — 전 종목 (2026-12-02 UX 정리) ──────────────────────────────
// 경보(TASK-198)·실행 시점이 된 보류·점검 항목을 종목 구분 없이 한 목록으로. 우선순위:
// 긴급 경보 → 필수 점검 → 실행 시점 도래 → 권장 점검 → 주의 경보 → 예정. 아직 날짜가 안 된 보류는 뺀다.
// 점검 항목(2026-12-07)은 옛 '보유 점검' 모달의 판정(lib/holdings-review) — 갱신 필요 외에
// 재평가 필요·실적 후 미점검·논제 충돌·보유 중 keep 없음/논제 없음까지. 보유 목록을 못 받으면 갱신 필요만.
// 감시기가 언제 돌았는지가 보여야 "할 일 없음"을 믿을 수 있다 — 머리에 기준 종가·실행 시각을 적는다.
type TodayItem = {
  key: string;
  /** 경보면 그 id — '확인'으로 지울 수 있다. 갱신·보류는 스킬 실행(콜 기록)으로만 사라진다. */
  ackId?: string;
  ticker: string;
  rank: number;
  tone: "danger" | "warn" | "info";
  label: string;
  title: string;
  command?: string;
};
const TODAY_SHOW = 6;

const REVIEW_ROW = {
  danger: { rank: 0.5, tone: "danger", label: "필수" },
  warn: { rank: 2, tone: "info", label: "점검" },
  info: { rank: 4, tone: "info", label: "예정" },
} as const;

function TodayPanel({
  groups,
  reviews,
  alertMap,
  deferrals,
  snap,
  onAck,
  onOpen,
}: {
  groups: ThesisGroup[];
  /** 점검 판정. null 이면 보유 목록이 아직 없다 — 논제 묶음의 갱신 필요만 쓴다. */
  reviews: TickerReview[] | null;
  alertMap: Map<string, MetricAlert[]>;
  deferrals: Map<string, ActiveDeferral>;
  snap: AlertSnapshot | null;
  onAck: (id: string) => void;
  onOpen: (ticker: string) => void;
}) {
  const [all, setAll] = useState(false);
  const items: TodayItem[] = [];
  for (const g of groups) {
    const t = g.ticker;
    for (const a of alertMap.get(t) ?? []) {
      items.push({
        key: a.id,
        ackId: a.id,
        ticker: t,
        rank: a.severity === "high" ? 0 : 3,
        tone: a.severity === "high" ? "danger" : "warn",
        label: a.severity === "high" ? "긴급" : "주의",
        title: a.title,
        command: a.skill ? `${a.skill} ${t}` : undefined,
      });
    }
    const d = deferrals.get(t);
    if (d?.due) {
      items.push({
        key: `${t}:deferral`,
        ticker: t,
        rank: 1,
        tone: "info",
        label: "실행 시점",
        title: d.why ? `보류했던 실행 — ${d.why}` : "보류했던 실행",
        command: d.skill ? `/${d.skill} ${t}` : undefined,
      });
    }
    if (!reviews) {
      for (const f of g.refresh) {
        items.push({
          key: `${t}:refresh:${f.skill}`,
          ticker: t,
          rank: 2,
          tone: "info",
          label: "점검",
          title: f.reasons[0] ?? `${f.skill} 다시 실행`,
          command: `/${f.skill} ${t}`,
        });
      }
    }
  }
  // 점검 판정은 논제가 없는 보유 종목도 포함하므로 groups 루프 밖에서 넣는다.
  for (const r of reviews ?? []) {
    for (const it of r.items) {
      const row = REVIEW_ROW[it.severity];
      items.push({
        key: `${r.ticker}:review:${it.skill}`,
        ticker: r.ticker,
        rank: row.rank,
        tone: row.tone,
        label: row.label,
        title: it.reasons.join(" · "),
        command: it.severity === "info" ? undefined : it.command,
      });
    }
  }
  items.sort((a, b) => a.rank - b.rank || a.ticker.localeCompare(b.ticker));
  const shown = all ? items : items.slice(0, TODAY_SHOW);
  const ran =
    snap?.generatedAt &&
    new Date(snap.generatedAt).toLocaleString("ko-KR", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });

  return (
    <section className="mb-6 rounded-2xl bg-canvas-card p-5">
      <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-[17px] font-bold text-ink">
          오늘 할 일 <span className="ml-1 font-mono text-[15px] text-mute">{items.length}</span>
        </h3>
        <span className="text-[12px] text-mute" title="tools/watch_metrics.py — 응답 종료 훅이 12시간마다 자동 실행">
          {ran ? `지표 감시 ${ran} · 종가 ${snap?.asOfClose ?? "—"} 기준` : "지표 감시 기록 없음"}
        </span>
      </div>
      {items.length === 0 ? (
        <p className="text-[14px] text-body">지금 확인할 종목이 없습니다.</p>
      ) : (
        <ul className="flex flex-col divide-y divide-canvas-soft">
          {shown.map((it) => (
            <li key={it.key} className="flex flex-col gap-2 py-2.5 first:pt-0 last:pb-0 md:flex-row md:items-center md:gap-3">
              <div className="flex min-w-0 flex-1 items-center gap-2.5">
                <StatusChip tone={it.tone} size="sm" className="w-[64px] justify-center">
                  {it.label}
                </StatusChip>
                <button
                  type="button"
                  onClick={() => onOpen(it.ticker)}
                  className="w-14 shrink-0 text-left font-mono text-[14px] font-bold text-ink underline-offset-2 hover:underline"
                  title={`${it.ticker} 카드 열기`}
                >
                  {it.ticker}
                </button>
                <span className="min-w-0 truncate text-[13.5px] text-body" title={it.title}>
                  {it.title}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5 self-start md:self-center">
                {it.command && <CopyCommand command={it.command} size="sm" />}
                {it.ackId && <AckButton onClick={() => onAck(it.ackId as string)} />}
              </div>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-[11.5px] text-mute">
        스킬을 돌려 판단이 기록되면 자동으로 사라집니다. /news-pulse 경보는 뉴스펄스 보고서가 저장되면 사라집니다.
      </p>
      {items.length > TODAY_SHOW && (
        <button
          type="button"
          onClick={() => setAll((v) => !v)}
          className="mt-2 min-h-8 rounded-lg px-2 text-[12px] text-mute transition-colors hover:bg-canvas-soft hover:text-ink"
        >
          {all ? "접기" : `${items.length - TODAY_SHOW}건 더 보기`}
        </button>
      )}
    </section>
  );
}

function AckButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      title="처리했으면 확인 — 이 경보를 목록에서 지우고 감시기도 다시 띄우지 않는다"
      className="min-h-8 rounded-lg px-2.5 text-[12px] text-mute transition-colors hover:bg-canvas-mid hover:text-ink"
    >
      확인
    </button>
  );
}

// ── 지금 할 일 (2026-12-02 UX 정리) ───────────────────────────────────────
// 경보·갱신 필요·실행 보류·논제 충돌이 각자 다른 모양의 배너로 흩어져 있었다. 사용자가 이 카드에서
// 알고 싶은 건 "뭘 해야 하나" 하나다 — 한 목록으로 모으고, 항목마다 ①무슨 일 ②이유 한 줄 ③복사할 명령.
type TodoItem = {
  key: string;
  ackId?: string;
  tone: "danger" | "warn" | "info" | "neutral";
  label: string;
  title: string;
  detail?: string;
  command?: string;
};

function TodoPanel({
  ticker,
  alerts,
  refresh,
  deferral,
  conflict,
  onAck,
}: {
  ticker: string;
  alerts: MetricAlert[];
  refresh: RefreshFlag[];
  deferral: ActiveDeferral | null;
  conflict: { reasons: string[] } | null;
  onAck: (id: string) => void;
}) {
  const items: TodoItem[] = [];
  for (const a of alerts) {
    items.push({
      key: a.id,
      ackId: a.id,
      tone: a.severity === "high" ? "danger" : "warn",
      label: a.severity === "high" ? "긴급" : "주의",
      title: a.title,
      detail: `${a.detail} · ${a.since}부터`,
      command: a.skill ? `${a.skill} ${ticker}` : undefined,
    });
  }
  if (deferral) {
    items.push({
      key: "deferral",
      tone: deferral.due ? "info" : "neutral",
      label: deferral.due ? "실행 시점" : "보류 중",
      title: deferral.due ? `${deferral.runAfter}부터 실행 가능` : `${deferral.runAfter}까지 보류`,
      detail: [deferral.why, deferral.plan ? `그때: ${deferral.plan}` : ""].filter(Boolean).join(" · "),
      command: deferral.skill ? `/${deferral.skill} ${ticker}` : undefined,
    });
  }
  for (const f of refresh) {
    items.push({
      key: `refresh:${f.skill}`,
      tone: "info",
      label: "갱신",
      title: `${f.skill} 다시 실행`,
      detail: `${f.date} 판단 · ${f.reasons.join(" · ")}`,
      command: `/${f.skill} ${ticker}`,
    });
  }
  if (conflict) {
    items.push({
      key: "conflict",
      tone: "warn",
      label: "충돌",
      title: "스킬끼리 판단이 갈림",
      detail: conflict.reasons.join(" · "),
    });
  }
  if (items.length === 0) return null;
  return (
    <section className="mb-3 rounded-xl bg-canvas-soft p-3">
      <h4 className="mb-2 text-[13px] font-bold text-ink">지금 할 일</h4>
      <ul className="flex flex-col divide-y divide-canvas-mid">
        {items.map((it) => (
          <li key={it.key} className="flex flex-col gap-1.5 py-2.5 first:pt-0 last:pb-0 md:flex-row md:items-center md:gap-3">
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <div className="flex items-center gap-2">
                <StatusChip tone={it.tone} size="sm">
                  {it.label}
                </StatusChip>
                <span className="min-w-0 text-[14px] font-bold text-ink">{it.title}</span>
              </div>
              {it.detail && <p className="text-[12.5px] leading-relaxed text-body">{it.detail}</p>}
            </div>
            <div className="flex shrink-0 items-center gap-1.5 self-start md:self-center">
              {it.command && <CopyCommand command={it.command} size="sm" />}
              {it.ackId && <AckButton onClick={() => onAck(it.ackId as string)} />}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ── 실시간 밸류에이션 (TASK-199) ──────────────────────────────────────────
// 분모(EPS·FCF·주식수)는 최근 분기 공시, 분자는 지금 주가. 판단에 쓰는 세 칸만 먼저 보이고
// (PER·현재가/내재가치·FCF yield) 나머지는 '더보기'로 접는다 — 7칸을 한꺼번에 펼치면 어디를 봐야 할지 모른다.
function LiveValuation({ f, price, fairValue }: { f: FundamentalsCache | null; price: number | null; fairValue: number | null }) {
  const [more, setMore] = useState(false);
  const m = liveMetrics(f, price);
  if (!m) return null;
  const ivPct = price != null && fairValue != null && fairValue > 0 ? (price / fairValue) * 100 : null;
  const pct = (v: number | null, d = 1) => (v == null ? "—" : `${v.toFixed(d)}%`);
  const peNote = m.epsInflated
    ? "순이익>영업이익 · PER 과소"
    : m.peHistoryShort
      ? `이력 ${f?.peHistory?.years}년 · 비교 생략`
      : m.peZone && f?.peHistory
        ? `10년 ${f.peHistory.min}~${f.peHistory.median10}~${f.peHistory.p75}x · ${PE_ZONE_LABEL[m.peZone]}`
        : undefined;
  const head: { label: string; value: string; note?: string; title?: string }[] = [
    {
      label: "PER (TTM)",
      value: m.pe == null ? "—" : `${m.pe.toFixed(1)}x`,
      note: peNote,
      title: m.epsInflated
        ? "순이익이 영업이익보다 크다 — 지분 평가이익 등 영업 외 이익이 EPS 를 부풀려 PER 이 실제보다 낮아 보인다"
        : undefined,
    },
    {
      label: "현재가 / 내재가치",
      value: pct(ivPct, 0),
      note: ivPct == null ? undefined : ivPct <= 100 ? "내재가치 아래" : "내재가치 위",
    },
    { label: "FCF yield", value: pct(m.fcfYieldPct) },
  ];
  const rest: { label: string; value: string }[] = [
    { label: "시가총액", value: fmtCap(m.marketCap) },
    { label: "분기 매출 YoY", value: m.revenueYoyPct == null ? "—" : `${m.revenueYoyPct >= 0 ? "+" : ""}${m.revenueYoyPct.toFixed(1)}%` },
    { label: "영업이익률 TTM", value: pct(m.opMarginTtmPct) },
    { label: "ROE", value: pct(m.roePct) },
  ];
  const cell = (c: { label: string; value: string; note?: string; title?: string }) => (
    <div key={c.label} className="min-w-0" title={c.title ?? c.note}>
      <dt className="text-[11.5px] text-mute">{c.label}</dt>
      <dd className="font-mono text-[16px] font-bold tracking-[-0.02em] text-ink">{c.value}</dd>
      {/* 잘리면 경고의 핵심이 안 보인다(2026-12-02 GOOGL) — 줄바꿈을 허용한다 */}
      {c.note && <dd className="break-keep text-[11px] leading-snug text-mute">{c.note}</dd>}
    </div>
  );
  return (
    <section className="mb-3 rounded-xl bg-canvas-soft p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-2">
        <h4 className="text-[13px] font-bold text-ink">지금 가격 기준</h4>
        <span className="text-[11px] text-mute" title={`분모 = ${m.asOfForm ?? ""} ${m.asOfEnd}${m.asOfFiled ? ` (${m.asOfFiled} 제출)` : ""}`}>
          실적 {m.asOfEnd} 기준
          {!m.priced && m.currency !== "USD" ? ` · ${m.currency} 보고라 가격 비율 생략` : ""}
        </span>
      </div>
      <dl className="grid grid-cols-3 gap-x-4 gap-y-2">{head.map(cell)}</dl>
      {more && <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-canvas-mid pt-3 sm:grid-cols-4">{rest.map(cell)}</dl>}
      <button
        type="button"
        onClick={() => setMore((v) => !v)}
        className="mt-2 min-h-8 rounded-lg px-2 text-[12px] text-mute transition-colors hover:bg-canvas-mid hover:text-ink"
      >
        {more ? "지표 접기" : "지표 더보기"}
      </button>
    </section>
  );
}

// ── 실행 보류 메모 ────────────────────────────────────────────────────────
function deferralTitle(d: ActiveDeferral): string {
  const head = d.due ? `실행 시점 도래 (${d.runAfter}~)` : `${d.runAfter}부터 실행`;
  return [`${head}${d.skill ? ` — /${d.skill}` : ""}`, d.why, d.plan ? `그때: ${d.plan}` : ""]
    .filter(Boolean)
    .join("\n");
}

// ── 논제 한 건(= 보고서 한 건의 결론) ────────────────────────────────────
// 출처 줄 → 건강도 근거 → 래더 그림 → 주가 이력. 예전 2×3 숫자 표(시점가·경과·SPY·
// 초과수익·기회비용)는 서로 파생되는 값이 겹치고 판단에 쓰이지 않아 제거했다.
//
// 핵심 가정·레드라인·판단 근거 산문은 보고서 원문이 정본이라 스킬 이름을 눌러 모달로 본다.
function ThesisBlock({
  call: c,
  avgPrice,
  onOpenReport,
  refresh,
}: {
  call: ScoredCall;
  avgPrice: number | null;
  onOpenReport: (path: string) => void;
  refresh: RefreshFlag | null;
}) {
  const meta = BAND_META[c.call] ?? BAND_META.buy;
  const tranches = useMemo(() => parseTranches(c.target?.tranches), [c.target?.tranches]);
  const hasLadder = useMemo(() => pricedTranches(tranches).length > 0, [tranches]);
  // 🔴 래더 결측을 지적할 대상은 **앞으로 살 계획이 있는 콜**이다 — hold(진입 대기) ·
  // buy(분할 매수) · **keep(증액)**. avoid 만 제외한다(살 생각이 없다).
  // keep 을 뺐던 이전 판은 "보유 종목엔 집행할 진입이 없다"고 봤는데, 그게 틀렸다:
  // 보유 종목에도 **추가 매수 구간**이 있고, 그게 없으면 주가가 내려와도 얼마에 얼마나
  // 살지 결정할 수 없다(TASK-114). 다만 진입과 증액은 다른 일이라 라벨을 가른다.
  const ladderExpected = c.call !== "avoid";
  const ladderNoun = c.call === "keep" ? "증액 래더" : "진입 래더";
  const st = STATUS_STYLE[c.status] ?? STATUS_STYLE.unknown;
  const cl = CALL_LABEL[c.call] ?? CALL_LABEL.hold;
  // 과거 주가 차트는 '그 가격에 올 법한가'의 근거다 — 판단 자체가 아니라 접어 둔다(2026-12-02 UX 정리).
  const [showChart, setShowChart] = useState(false);


  return (
    <div className="min-w-0">
      {/* 출처 한 줄 — 어느 보고서가 낸 결론인지. 칩 구성은 모든 논제가 동일하다. */}
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${cl.color}`}>{cl.label}</span>
        {c.report ? (
          <button
            onClick={() => onOpenReport(c.report as string)}
            className="max-w-[200px] truncate text-[12px] text-body underline underline-offset-2 transition-colors hover:text-ink"
            title={`${c.report} — 눌러서 보고서 보기`}
          >
            {c.skill} 보고서
          </button>
        ) : (
          <span className="max-w-[200px] truncate text-[12px] text-mute">{c.skill}</span>
        )}
        <span className="font-mono text-[11px] text-mute">{c.date}</span>
        <span
          className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ${st.color}`}
          title="이 판단의 채점 상태"
        >
          <span className={`inline-block h-1.5 w-1.5 rounded-full ${st.dot}`} />
          {st.label}
        </span>
        {refresh && (
          <span
            className="rounded-full bg-twilight/20 px-2 py-0.5 text-[11px] font-medium text-twilight"
            title={refresh.reasons.join("\n")}
          >
            갱신 필요
          </span>
        )}
      </div>

      {/* 회피 콜은 래더·건강도가 없어 "왜 뺐나"가 비어 보인다 — 기록된 사유를 그대로 보인다(TASK-192). */}
      {c.call === "avoid" && c.reason && (
        <p className="mb-2 rounded-xl bg-canvas-soft px-3 py-2 text-[12.5px] leading-relaxed text-body">
          <span className="mr-1.5 text-[12px] font-bold text-ink">회피 사유</span>
          {c.reason}
        </p>
      )}

      {/* 건강도 근거(조건별 충족 목록)는 화면에서 뺐다(2026-11-24) — 원장 healthChecks 와
          보고서에는 그대로 남고, 처방 칸의 레드라인 판정이 그 값을 쓴다. */}

      <LadderChart
        tranches={tranches}
        band={c.target ?? null}
        bandLabel={meta.long}
        priceNow={c.priceNow}
        avgPrice={avgPrice}
        noChaseAbove={c.target?.noChaseAbove ?? null}
      />

      {/* 래더가 '어느 가격에 얼마씩'이라면, 이 그림은 '그 가격에 올 법한가'를 답한다
          (TASK-136). 과거 낙폭 분포를 그림으로 보여준다. */}
      {hasLadder && (
        <button
          type="button"
          onClick={() => setShowChart((v) => !v)}
          aria-expanded={showChart}
          className="mt-2 min-h-8 rounded-lg px-2 text-[12px] text-mute transition-colors hover:bg-canvas-soft hover:text-ink"
        >
          {showChart ? "주가 차트 접기" : "주가 차트 보기 — 이 가격에 올 법한가"}
        </button>
      )}
      {showChart && (
        <PriceHistoryChart
          ticker={c.ticker}
          tranches={tranches}
          priceNow={c.priceNow}
          noChaseAbove={c.target?.noChaseAbove ?? null}
        />
      )}

      {/* 래더가 없는 논제는 그림이 밴드 눈금 두 개뿐이라 "왜 비었나"를 말해줘야 한다.
          밴드 양끝 두 숫자는 실행할 수 없다(CLAUDE.md '진입 밴드는 래더로 쓴다'). */}
      {ladderExpected && !hasLadder && (
        <p className="mt-1.5 text-[12px] leading-relaxed text-mute" title={TRANCHE_HOWTO}>
          {ladderNoun} <span className="text-warn">□ 미산출</span> —{" "}
          {c.call === "keep"
            ? "보유 중이어도 추가 매수 구간이 없으면 주가가 내려왔을 때 얼마에 얼마나 살지 정할 수 없다."
            : "밴드 양끝만으로는 집행할 수 없다."}{" "}
          차수·비중은 다음 검토 때 산출한다.
        </p>
      )}
    </div>
  );
}

// ── 보유 처방(2026-11-24) ─────────────────────────────────────────────────
// 판정 축(success/danger/warn) 칩. 글자가 주이고 색은 보조다. 근거 문장은 툴팁으로.
const ACTION_META: Record<HoldingAction, { label: string; tone: "danger" | "warn" | "info" | "neutral" | "success" }> = {
  sell: { label: "매도", tone: "danger" },
  trim: { label: "감량", tone: "warn" },
  freeze: { label: "증액 중단", tone: "info" },
  hold: { label: "보유", tone: "success" },
  review: { label: "판정 불가", tone: "neutral" },
};

function ActionBadge({ action }: { action: { action: HoldingAction; why: string } | null }) {
  if (!action) return <span className="font-mono text-[11px] text-mute">—</span>;
  const m = ACTION_META[action.action];
  return (
    <StatusChip tone={m.tone} size="sm" title={action.why} className="whitespace-nowrap">
      {m.label}
    </StatusChip>
  );
}

// ── 매수까지 거리 ───────────────────────────────────────────────────────────
// 다음 매수가는 항상 현재가 아래라 pct 는 음수다. 부호 대신 "12.3% 하락 시"로 말한다(TASK-160).
function GapText({ pct, size }: { pct: number; size: "lg" | "sm" }) {
  const n = Math.abs(pct).toFixed(1);
  return size === "lg" ? (
    <span className="flex items-baseline gap-1 whitespace-nowrap">
      <span className="font-mono text-[16px] font-bold tracking-[-0.02em] text-ink">{n}%</span>
      <span className="text-[10.5px] text-mute">하락 시</span>
    </span>
  ) : (
    <span className="whitespace-nowrap font-mono text-body">
      {n}% <span className="text-mute">하락 시</span>
    </span>
  );
}
