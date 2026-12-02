#!/usr/bin/env python3
"""Stop 훅 엔트리포인트 — reports/ 하위 변경된 .md 를 로컬 git 에 커밋한다(push 없음).

보고서 저장소는 **파일시스템 + git** 이다(Supabase 발행 경로는 폐지됨). 대시보드는
reports/*.md 를 직접 읽으므로 화면 반영에는 커밋이 필요 없고, 이 훅의 목적은
**이력·백업**이다 — 실수로 지워도 `git checkout` 으로 되돌릴 수 있게 한다.

훅으로 실행되므로 **어떤 경우에도 세션을 막지 않는다**: 실패해도 종료코드 0,
표준출력은 Claude Code 훅 JSON(systemMessage) 한 줄만 낸다.

수동 실행:
    python3 tools/commit_reports.py            # 커밋
    python3 tools/commit_reports.py --dry-run  # 대상만 출력
"""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

# Windows 콘솔(cp949)에서 한글·이모지 출력 시 UnicodeEncodeError 로 죽는 것을 막는다.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8")  # type: ignore[union-attr]
    except (AttributeError, ValueError):
        pass


def git(*args: str, timeout: int = 30) -> subprocess.CompletedProcess:
    # encoding 명시 필수: 자식(git)이 UTF-8 을 내는데 부모가 cp949 로 디코딩하면
    # 한글 경로/파일명에서 UnicodeDecodeError 로 죽는다(errors=replace 로 방어).
    return subprocess.run(
        ["git", *args],
        cwd=REPO_ROOT, capture_output=True, text=True, timeout=timeout,
        encoding="utf-8", errors="replace",
    )


def changed_reports() -> tuple[list[str], list[str]]:
    """(추가·수정된 경로, 삭제된 경로). core.quotepath=false 로 한글 파일명도 그대로 받는다.

    --untracked-files=all 필수: 이게 없으면 git 이 **완전히 새로운 폴더**(예: 처음
    만드는 티커 reports/CEG/)를 파일 단위로 나열하지 않고 `?? reports/CEG/` 폴더 하나로
    접어버린다. 그러면 경로가 .md 로 안 끝나 아래 필터에서 스킵돼 **새 종목의 첫 보고서가
    영영 커밋되지 않는다**. -uall 로 폴더를 파일 단위로 펼쳐야 한다.
    """
    out = git("-c", "core.quotepath=false", "status", "--porcelain",
              "--untracked-files=all", "--", "reports/")
    if out.returncode != 0:
        return [], []

    targets: list[str] = []
    deleted: list[str] = []
    for line in out.stdout.splitlines():
        if len(line) < 4:
            continue
        status, path = line[:2], line[3:]
        # 리네임/복사는 "old -> new" 형태 — 새 경로만 대상이다.
        if " -> " in path:
            path = path.split(" -> ", 1)[1]
        path = path.strip('"')
        if not path.endswith(".md"):
            continue
        # `_` 로 시작하는 파일/폴더는 **보고서가 아니라 원자료 캐시·공유 코퍼스**다
        # (예: reports/{티커}/_data.md — SEC XBRL 기계추출 결과,
        #      reports/{티커}/_q2-primary/*.md — Agent 들이 공유하는 1차 자료 발췌).
        # 대시보드(lib/reports-store.ts)도 같은 규칙으로 목록에서 제외한다.
        if any(seg.startswith("_") for seg in path.split("/")[1:]):
            continue
        if "D" in status:
            deleted.append(path)
        else:
            targets.append(path)
    return sorted(set(targets)), sorted(set(deleted))


LEDGER_REL = "data/calls.jsonl"
# 보정 측정 이력(TASK-180) — 판단 기록부처럼 append-only 원본이라 같은 백업 대상이다.
CALIBRATION_REL = "data/calibration.jsonl"
# 실험실(TASK-185) — 판단 기록부와 사전 등록 증거인 주간 스크리닝 결과. 캐시(data/_lab/cache/)는 .gitignore.
LAB_RELS = ("data/lab-calls.jsonl", "data/_lab", "site/lab/picks.json")
# 토스 체결 거울(data/trades.jsonl · TASK-196)은 커밋하지 않는다 — 실제 보유·매매가라 공개 저장소에
# 올리면 안 된다(.gitignore). 로컬 파일만 원본이고 git 백업이 없다.
# 실행 보류 메모(tools/record_deferral.py) — append-only. 판단 사유 칸의 '⏳ 실행 보류'가 여기서 온다.
DEFERRALS_REL = "data/deferrals.jsonl"
DATA_RELS = (LEDGER_REL, CALIBRATION_REL, DEFERRALS_REL, *LAB_RELS)

# 토스 동기화 주기(분). 토스 주문 조회는 호출 한도가 있고 매 응답마다 부를 이유가 없다.
TOSS_SYNC_EVERY_MIN = 60

# 지표 감시기(tools/watch_metrics.py · TASK-198) 주기(시간). 일봉·공시 기준이라 하루 2번이면 충분하다.
WATCH_EVERY_HOURS = 12
# 감시기를 띄운 뒤 이 시간 안에는 다시 띄우지 않는다(실행 중 연속 응답에 중복 실행 방지).
WATCH_SPAWN_GUARD_MIN = 10
LIVE_DIR = REPO_ROOT / "data" / "_live"
WATCH_SPAWNED = LIVE_DIR / ".watch-spawned"
WATCH_NOTIFIED = LIVE_DIR / ".watch-notified.json"


def ledger_changed(rel: str = LEDGER_REL) -> bool:
    # --untracked-files=all: 처음 생긴 파일(?? 상태)도 잡는다.
    out = git("status", "--porcelain", "--untracked-files=all", "--", rel)
    return out.returncode == 0 and bool(out.stdout.strip())


def sync_toss() -> None:
    """토스 체결을 data/trades.jsonl 로 가져온다(TASK-196). 1시간에 한 번만.
    새 체결이 있으면 알린다 — 보유 종목의 판단(keep 콜)은 사람이 정해야 하므로 자동 기록하지 않는다.
    토스 미연결(IP 미등록·키 없음)이면 조용히 넘어간다 — 다음 훅에서 다시 시도한다."""
    try:
        sys.path.insert(0, str(REPO_ROOT / "tools"))
        import sync_toss_trades as st
        if not st.stale(TOSS_SYNC_EVERY_MIN):
            return
        res = st.sync()
    except Exception:  # noqa: BLE001 — 네트워크·인증 실패로 세션을 막지 않는다
        return
    lines = [f"🆕 토스 체결 {st.describe(t)}" for t in res["added"]]
    lines += [f"⚠️ {w}" for w in res["warnings"]]
    if lines:
        emit("\n".join(lines[:8]) + ("\n…" if len(lines) > 8 else ""))


def watch_metrics() -> None:
    """지표 감시기(TASK-198). ① 새 경보가 있으면 알린다 ② 스냅샷이 낡았으면 백그라운드로 다시 돌린다.

    감시기는 종목당 Yahoo·SEC 를 조회해 수십 초가 걸릴 수 있다 — 훅이 기다리면 매 응답 끝이 느려지므로
    분리 실행하고, 결과는 **다음** 응답 끝에 알린다. 어떤 실패도 세션을 막지 않는다."""
    try:
        sys.path.insert(0, str(REPO_ROOT / "tools"))
        import time
        import watch_metrics as wm

        snap = wm.read_snapshot()
        if snap:
            try:
                seen = set(json.loads(WATCH_NOTIFIED.read_text(encoding="utf-8")))
            except (OSError, ValueError):
                seen = set()
            ids = [a["id"] for a in snap.get("alerts", [])]
            fresh = [a for a in snap.get("alerts", []) if a["id"] not in seen]
            if fresh:
                lines = [wm.describe(a) for a in fresh[:6]]
                more = f"\n… 외 {len(fresh) - 6}건" if len(fresh) > 6 else ""
                emit("지표 감시 새 경보 (대시보드 트랙레코드 탭):\n" + "\n".join(lines) + more)
            # 해소된 경보는 목록에서 빠진다 — 다시 생기면 다시 알린다.
            WATCH_NOTIFIED.parent.mkdir(parents=True, exist_ok=True)
            WATCH_NOTIFIED.write_text(json.dumps(ids), encoding="utf-8")

        if not wm.stale(WATCH_EVERY_HOURS):
            return
        try:
            if time.time() - WATCH_SPAWNED.stat().st_mtime < WATCH_SPAWN_GUARD_MIN * 60:
                return
        except OSError:
            pass
        LIVE_DIR.mkdir(parents=True, exist_ok=True)
        WATCH_SPAWNED.write_text("", encoding="utf-8")
        kw: dict = {"cwd": str(REPO_ROOT), "stdout": subprocess.DEVNULL, "stderr": subprocess.DEVNULL,
                    "stdin": subprocess.DEVNULL}
        if sys.platform == "win32":
            kw["creationflags"] = subprocess.DETACHED_PROCESS | subprocess.CREATE_NEW_PROCESS_GROUP  # type: ignore[attr-defined]
        else:
            kw["start_new_session"] = True
        subprocess.Popen([sys.executable, str(REPO_ROOT / "tools" / "watch_metrics.py")], **kw)
    except Exception:  # noqa: BLE001 — 훅은 세션을 막지 않는다
        return


def sync_track_record() -> None:
    """track-record.md 표를 기록부에서 다시 그린다(TASK-172). record_call.py 가 이미 하지만,
    기록부를 다른 경로로 고친 경우의 안전망이다. 실패해도 커밋은 계속한다."""
    try:
        sys.path.insert(0, str(REPO_ROOT / "tools"))
        import contextlib
        import io
        import render_track_record
        # 훅 stdout 은 JSON 한 줄이어야 한다 — 렌더러의 안내 출력은 버린다.
        with contextlib.redirect_stdout(io.StringIO()):
            render_track_record.main([])
    except Exception as e:  # noqa: BLE001 — 훅은 세션을 막지 않는다
        emit(f"⚠️ track-record.md 표 갱신 실패 — {type(e).__name__}: {e}")


_MESSAGES: list[str] = []


def emit(message: str) -> None:
    """메시지를 모은다 — 훅 규약상 stdout 은 JSON **한 줄**이어야 하므로 끝에 flush() 가 한 번에 낸다.
    (토스 체결 알림 · 감시 경보 · 커밋 결과가 한 응답에서 함께 나올 수 있다.)"""
    _MESSAGES.append(message)


def flush() -> None:
    """Claude Code 훅 규약: stdout 에 JSON 한 줄. systemMessage 는 사용자에게 표시된다."""
    if _MESSAGES:
        print(json.dumps({"systemMessage": "\n".join(_MESSAGES)}, ensure_ascii=False))
        _MESSAGES.clear()


def main() -> int:
    ap = argparse.ArgumentParser(description="변경된 보고서를 로컬 git 에 커밋")
    ap.add_argument("--dry-run", action="store_true", help="대상만 출력하고 종료")
    args = ap.parse_args()

    if not args.dry_run:
        sync_toss()
        watch_metrics()
        sync_track_record()
    targets, deleted = changed_reports()
    # 판단 기록부도 같은 이력·백업 대상이다(TASK-172) — 표의 원본이 커밋 안 된 채 남지 않게.
    for rel in DATA_RELS:
        if ledger_changed(rel):
            targets.append(rel)
    if not targets and not deleted:
        if args.dry_run:
            print("커밋 대상 없음.")
        return 0

    if args.dry_run:
        for t in targets:
            print(f"  추가/수정: {t}")
        for d in deleted:
            print(f"  삭제: {d}")
        return 0

    # 삭제도 함께 스테이징한다(대시보드에서 지운 보고서가 다음 턴마다 다시 잡히지 않게).
    paths = targets + deleted
    # 이미 스테이징된 삭제(`D ` — 인덱스에서도 빠진 경로)를 add 에 넘기면 git 이
    # "pathspec did not match" 로 **add 전체를 중단**한다 — 그러면 아무것도 스테이징되지 않고
    # 커밋이 엉뚱한 새 파일 이름으로 실패한다(2026-10-28~29 자동 커밋 전부 실패한 원인).
    # 인덱스에 남은 삭제(` D`)만 add 하고, 이미 스테이징된 삭제는 커밋 pathspec 에만 넣는다.
    in_index = set(git("-c", "core.quotepath=false", "ls-files", "--", *deleted).stdout.splitlines()) if deleted else set()
    to_add = targets + [d for d in deleted if d in in_index]
    added = git("add", "--all", "--", *to_add)
    if added.returncode != 0:
        detail = (added.stderr or added.stdout).strip().splitlines()
        emit(f"⚠️ 보고서 스테이징 실패 ({len(to_add)}건) — {detail[-1] if detail else added.returncode}\n"
             f"수동 실행: python3 tools/commit_reports.py")
        return 0

    if len(paths) == 1:
        subject = f"reports: {Path(paths[0]).name} 갱신"
    else:
        subject = f"reports: {len(paths)}건 갱신"
    commit = git("commit", "-m", subject, "--", *paths)
    if commit.returncode != 0:
        if "nothing to commit" in commit.stdout:
            return 0
        detail = (commit.stderr or commit.stdout).strip().splitlines()
        tail = detail[-1] if detail else f"종료코드 {commit.returncode}"
        emit(f"⚠️ 보고서 로컬 커밋 실패 ({len(paths)}건) — {tail}\n"
             f"수동 실행: python3 tools/commit_reports.py")
        return 0  # 훅은 세션을 막지 않는다

    names = ", ".join(Path(p).name for p in paths[:4])
    if len(paths) > 4:
        names += f" 외 {len(paths) - 4}건"
    note = f" (삭제 {len(deleted)}건 포함)" if deleted else ""
    emit(f"✅ 보고서 {len(paths)}건 로컬 커밋{note}: {names}")
    return 0


if __name__ == "__main__":
    code = 0
    try:
        code = main()
    except Exception as e:  # 훅이 죽어도 세션은 살린다
        emit(f"⚠️ 보고서 커밋 훅 오류: {type(e).__name__}: {e}")
    flush()
    sys.exit(code)
