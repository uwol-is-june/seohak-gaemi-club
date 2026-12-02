"use client";
/**
 * CopyCommand — 터미널에 붙여 넣을 명령 한 줄 + 복사 버튼.
 *
 * 경보·보류 메모·보유 점검·일일 점검이 각자 클립보드 코드를 갖고 있었다. 한 곳에 둔다.
 * 명령 전체가 버튼이다(작은 아이콘만 누르게 하지 않는다 — 터치 타깃 44px 규칙).
 * 클립보드가 거부되면 '복사됨'을 띄우지 않는다 — 명령이 화면에 그대로 있으니 손으로 복사하면 된다.
 */

import { useCallback, useEffect, useRef, useState } from "react";

function CopyIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden>
      <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
      <path d="M10.5 3.5v-.5a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h.5" />
    </svg>
  );
}

function CheckIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
      <path d="M3.5 8.5l3 3 6-7" />
    </svg>
  );
}

export function CopyCommand({
  command,
  size = "md",
  className = "",
}: {
  command: string;
  /** sm = 목록 안 한 줄 · md = 블록 단독 */
  size?: "sm" | "md";
  className?: string;
}) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = useCallback(
    async (e: React.MouseEvent) => {
      e.stopPropagation(); // 카드 펼침/접힘 버튼 안에 있어도 카드를 토글하지 않는다
      try {
        await navigator.clipboard.writeText(command);
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1500);
      } catch {
        // 권한 거부 — 성공으로 표시하지 않는다
      }
    },
    [command]
  );

  return (
    <button
      type="button"
      onClick={copy}
      title={copied ? "복사됨" : "클릭해서 복사"}
      aria-label={`${command} 복사`}
      className={[
        "group inline-flex max-w-full items-center gap-2 rounded-lg bg-canvas-mid font-mono text-ink transition-colors hover:bg-canvas-mid/70 active:scale-[0.98]",
        size === "sm" ? "min-h-8 px-2.5 text-[12px]" : "min-h-10 px-3 text-[13px]",
        className,
      ].join(" ")}
    >
      <span className="truncate">{command}</span>
      <span className={`flex shrink-0 items-center gap-1 font-sans text-[11px] ${copied ? "text-success" : "text-mute group-hover:text-body"}`}>
        {copied ? <CheckIcon /> : <CopyIcon />}
        {copied ? "복사됨" : "복사"}
      </span>
    </button>
  );
}
