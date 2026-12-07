// 지표 감시 경보 스냅샷 파서 테스트 (TASK-198).  실행: node dashboard/lib/alerts.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { alertsByTicker, alertTitle, dropHandled, latestNewsDate, parseAcks, parseAlertSnapshot, topSeverity, type MetricAlert } from "./alerts.ts";

const A = (over: Partial<MetricAlert>): MetricAlert => ({
  id: "X:move-1d:2026-12-01",
  ticker: "XYZ",
  trigger: "move-1d",
  severity: "high",
  since: "2026-12-01",
  title: "당일 +10.9%",
  detail: "종가 $182",
  skill: "/news-pulse",
  ...over,
});

test("파일 없음·깨진 JSON 은 빈 스냅샷", () => {
  assert.deepEqual(parseAlertSnapshot(null).alerts, []);
  assert.deepEqual(parseAlertSnapshot("{oops").alerts, []);
});

test("모양이 다른 항목은 버린다", () => {
  const raw = JSON.stringify({
    generatedAt: "2026-12-02T00:00:00+00:00",
    asOfClose: "2026-12-01",
    alerts: [A({}), { ticker: "BAD" }, A({ severity: "low" as never })],
  });
  const s = parseAlertSnapshot(raw);
  assert.equal(s.alerts.length, 1);
  assert.equal(s.asOfClose, "2026-12-01");
});

test("종목별 묶음 · high 먼저 · 대표 등급", () => {
  const m = alertsByTicker([A({ severity: "mid", title: "추격" }), A({ title: "급등" }), A({ ticker: "abc" })]);
  assert.deepEqual(m.get("XYZ")?.map((a) => a.title), ["급등", "추격"]);
  assert.equal(topSeverity(m.get("XYZ") ?? []), "high");
  assert.equal(topSeverity([A({ severity: "mid" })]), "mid");
  assert.equal(topSeverity([]), null);
  assert.ok(m.has("ABC"));
});

test("처리한 경보 제외 — 사건 이후 콜 기록 · 확인 누름", () => {
  const list = [
    A({ id: "AOS:ladder:1차", ticker: "AOS", since: "2026-11-30" }),
    A({ id: "VRT:move-1d:2026-12-01", ticker: "VRT", since: "2026-12-01" }),
    A({ id: "POWL:move-1d:2026-12-01", ticker: "POWL", since: "2026-12-01" }),
    A({ id: "AXP:8-K:x:5.02", ticker: "AXP", since: "2026-11-25" }),
  ];
  const calls = [
    { ticker: "AOS", date: "2026-12-02" },
    { ticker: "VRT", date: "2026-12-02" },
    { ticker: "AXP", date: "2026-11-20" }, // 사건 전 콜은 확인이 아니다
  ];
  const left = dropHandled(list, calls, parseAcks(JSON.stringify(["POWL:move-1d:2026-12-01"])));
  assert.deepEqual(left.map((a) => a.ticker), ["AXP"]);
  assert.equal(parseAcks("{bad").size, 0);
});

test("툴팁에 스킬이 있으면 화살표로", () => {
  assert.match(alertTitle([A({})]), /당일 \+10\.9% → \/news-pulse/);
  assert.doesNotMatch(alertTitle([A({ skill: "" })]), /→/);
});

test("뉴스펄스 보고서가 사건 이후면 /news-pulse 경보만 처리됨 (2026-12-07 POWL)", () => {
  const list = [
    A({ id: "POWL:move-1d:2026-12-04", ticker: "POWL", since: "2026-12-04" }),
    A({ id: "POWL:8-K:x", ticker: "POWL", since: "2026-12-04", trigger: "8-K", skill: "/earnings-team" }),
    A({ id: "VRT:move-1d:2026-12-04", ticker: "VRT", since: "2026-12-04" }),
  ];
  const news = new Map([["POWL", "2026-12-07"], ["VRT", "2026-12-02"]]);
  const left = dropHandled(list, [], new Set(), news);
  assert.deepEqual(left.map((a) => a.id), ["POWL:8-K:x", "VRT:move-1d:2026-12-04"]);
  assert.equal(
    latestNewsDate("POWL", ["POWL-news-20261202.md", "POWL-news-20261207.md", "POWL-thesis.md", "AXP-news-20261230.md"]),
    "2026-12-07"
  );
  assert.equal(latestNewsDate("POWL", ["FinalReport.md"]), "");
});
