// 경보 '확인' (2026-12-02). /news-pulse 처럼 판단 기록부에 콜을 남기지 않는 스킬은 돌려도 경보가
// 사라질 신호가 없었다 — 사용자가 누른 경보 id 를 data/_live/alert-acks.json 에 남긴다.
// 화면(/api/calls)과 감시기(tools/watch_metrics.py)가 둘 다 이 파일을 읽어 그 경보를 다시 띄우지 않는다.
// 🔴 판단 기록부(calls.jsonl)는 건드리지 않는다 — 확인은 판단이 아니다. data/_live/ 는 .gitignore.

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { requireAuth } from "@/lib/api-auth";
import { parseAcks } from "@/lib/alerts";
import { repoPath } from "@/lib/repo-root";

const MAX_ACKS = 500; // 오래된 것부터 버린다 — 경보 id 는 사건 날짜를 품어 다시 쓰이지 않는다
const ID_RE = /^[A-Z0-9.\-]{1,12}:[a-z0-9\-]{1,16}:[^\s]{1,120}$/i;

export async function POST(request: Request) {
  const unauth = await requireAuth();
  if (unauth) return unauth;
  let id: unknown;
  try {
    id = (await request.json())?.id;
  } catch {
    return Response.json({ error: "본문이 올바르지 않습니다." }, { status: 400 });
  }
  if (typeof id !== "string" || !ID_RE.test(id)) {
    return Response.json({ error: "경보 id 형식이 올바르지 않습니다." }, { status: 400 });
  }
  const file = repoPath("data", "_live", "alert-acks.json");
  try {
    let raw: string | null = null;
    try {
      raw = await readFile(file, "utf-8");
    } catch {
      raw = null;
    }
    const acks = [...parseAcks(raw)].filter((x) => x !== id);
    acks.push(id);
    await mkdir(repoPath("data", "_live"), { recursive: true });
    const tmp = `${file}.tmp`;
    await writeFile(tmp, JSON.stringify(acks.slice(-MAX_ACKS), null, 1), "utf-8");
    await rename(tmp, file);
    return Response.json({ ok: true });
  } catch (err) {
    console.error("alerts ack:", err);
    return Response.json({ error: "확인을 저장하지 못했습니다." }, { status: 500 });
  }
}
