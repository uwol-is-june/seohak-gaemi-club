export interface SectorGroup {
  label: string;
  sectors: string[];
}

export interface FlowStep {
  title: string;
  description: string;
  inputLabel: string;
  inputPlaceholder: string;
  commandTemplate: string;
  outputFiles: string[];
  outputNote?: string;
  requiresCli?: boolean;
  sectorPicker?: { groups: SectorGroup[] };
  // true면 이 스텝 입력칸 위에 "내 보유 종목" 칩을 노출한다 (티커 입력 스텝).
  // 티커 입력 스텝끼리는 앞 스텝 값이 다음 스텝에 미리 채워진다.
  holdingsPicker?: boolean;
  // true면 입력이 비었을 때 예시값(placeholder)을 명령에 넣지 않고 인자 없이 낸다.
  // /portfolio-review 는 인자가 없으면 실제 보유(토스 체결)를 자동 로드하는데, 예시값
  // "AAPL 30%, ..." 이 들어가면 가짜 비중으로 점검이 돈다(2026-08-27 · 2026-11-13 재발).
  inputOptional?: boolean;
}

// 화면에 보여 줄/복사할 명령. 입력이 비었으면 예시값을 넣되, inputOptional 이면 인자를 뺀다.
export function buildCommand(step: FlowStep, input: string): string {
  const v = input.trim();
  if (!v && step.inputOptional) return step.commandTemplate.replace("{input}", "").trim();
  return step.commandTemplate.replace("{input}", v || step.inputPlaceholder);
}

export interface FlowStartPoint {
  id: string;
  label: string;
  description: string;
  fromStep: number;
}

// 분기별로 나눠 실행하는 플로우(포폴 점검)의 각 분기 정보
export interface FlowQuarter {
  label: string; // "1분기 점검"
  timing: string; // 권장 시기 "5월 중순"
  note: string; // 어떤 실적을 반영하는지
  /** 권장 시점(월, 1~12) — timing 문자열을 파싱하지 않고 날짜 계산에 직접 쓴다. */
  dueMonth: number;
  /** 권장 시점(일). 그 달의 며칠을 기준일로 볼 것인가. */
  dueDay: number;
}

export interface Flow {
  id: string;
  title: string;
  /** 플로우 부제. 없으면 렌더하지 않는다(실적 점검은 의도적으로 비워둠). */
  subtitle?: string;
  color: string;
  steps: FlowStep[];
  startPoints?: FlowStartPoint[];
  quarters?: FlowQuarter[]; // 있으면 분기별 카드로 표시 (포폴 점검)
}

// 종목 발굴 플로우의 섹터 선택지. '섹터 구조 파악'과 '후보 종목 압축' 두 스텝이 공유한다
// (TASK-63 — 두 곳에 복붙돼 있던 것을 단일 상수로 통합).
// '섹터 리서치' 탭의 분야(도메인) 그룹 기본값도 이 표에서 파생된다(TASK-81) — 리서치를
// 시작할 때 본 분류와 결과물을 묶는 분류를 같게 유지하기 위해 export 한다.
export const DISCOVERY_SECTOR_GROUPS: SectorGroup[] = [
  { label: "테크/AI",  sectors: ["AI Semiconductors", "AI Infrastructure", "Cloud Computing", "Cybersecurity", "Enterprise Software"] },
  { label: "금융",     sectors: ["Fintech Payments", "Digital Asset", "Insurance", "Investment Banking"] },
  { label: "헬스케어", sectors: ["GLP-1 / Obesity Drugs", "Medical Devices", "Biotech", "Health Insurance"] },
  { label: "소비",     sectors: ["Luxury / Brand", "E-commerce", "Warehouse Retail"] },
  { label: "에너지",   sectors: ["Nuclear Power", "Renewable Energy", "Oil & Gas"] },
  { label: "산업재",   sectors: ["Defense", "Electrical Equipment", "Aerospace"] },
  { label: "소재",     sectors: ["Copper / Mining", "Logistics", "Real Estate"] },
];

export const flows: Flow[] = [
  {
    id: "discovery",
    title: "종목 발굴",
    subtitle: "섹터 아이디어 → 후보 압축 → 논제 수립",
    color: "brand",
    startPoints: [
      {
        id: "sector",
        label: "시작점 A: 섹터 아이디어가 있을 때",
        description: "섹터 구조부터 파악해 후보 종목을 압축합니다.",
        fromStep: 0,
      },
      {
        id: "stock",
        label: "시작점 B: 특정 종목이 있을 때",
        description: "이미 살펴볼 종목이 있다면 버핏 체크부터 시작합니다. 열등주 제거(7지표)는 체크리스트 첫 단계에서 자동으로 돌아갑니다.",
        fromStep: 2,
      },
    ],
    steps: [
      {
        title: "섹터 구조 파악",
        description: "관심 섹터의 밸류체인, TAM, 주요 플레이어를 전체적으로 파악합니다.",
        inputLabel: "섹터명",
        inputPlaceholder: "AI Semiconductors",
        commandTemplate: "/industry-research {input}",
        outputFiles: ["reports/{input}-industry-{날짜}.md"],
        sectorPicker: { groups: DISCOVERY_SECTOR_GROUPS },
      },
      {
        title: "후보 종목 압축",
        description:
          "섹터 내 30~60개 종목에서 열등주(ROE·FCF·이자커버리지 등 7지표)를 먼저 일괄 제거하고, 생존 종목만 밸류에이션·재무구조·MOAT로 압축해 최종 3종목을 선정합니다.",
        inputLabel: "섹터명",
        inputPlaceholder: "AI Semiconductors",
        commandTemplate: "/industry-funnel {input}",
        outputFiles: ["reports/{input}-funnel-{날짜}.md", "reports/{티커}/{티커}-quality-screen-{날짜}.md"],
        sectorPicker: { groups: DISCOVERY_SECTOR_GROUPS },
      },
      {
        title: "버핏 6-게이트 체크",
        description: "통과한 종목들을 버핏 방식 6개 게이트로 매수 전 최종 검증합니다.",
        inputLabel: "통과한 종목들",
        inputPlaceholder: "NVDA, AMD",
        commandTemplate: "/investment-checklist {input}",
        outputFiles: ["reports/{input}/{input}-checklist-{날짜}.md"],
        requiresCli: true,
        holdingsPicker: true,
      },
      {
        title: "심층 분석",
        description: "최종 선정 종목을 4개 Agent 병렬 실행으로 4대 마스터 시각에서 깊이 분석합니다.",
        inputLabel: "최종 종목",
        inputPlaceholder: "NVDA",
        commandTemplate: "/investment-team {input}",
        outputFiles: ["reports/{input}/FinalReport.md", "reports/{input}/01~04-*.md"],
        requiresCli: true,
        holdingsPicker: true,
      },
      {
        title: "투자 논제 수립",
        description: "매수 이유를 5문장으로 정의하고, 핵심 가정과 레드라인 조건을 설정합니다.",
        inputLabel: "종목명",
        inputPlaceholder: "NVDA",
        commandTemplate: "/thesis-tracker {input}",
        outputFiles: ["reports/{input}/{input}-thesis.md"],
        holdingsPicker: true,
      },
    ],
  },
  {
    id: "earnings",
    title: "실적 점검",
    color: "brand",
    steps: [
      {
        title: "실적 정밀 분석",
        description:
          "SEC XBRL로 재무 기준선을 1회 확보한 뒤, 4대 거장이 병렬로 실적을 해석합니다. 원문과 어닝스 콜을 직접 독해해 숨겨진 신호를 발굴합니다.",
        inputLabel: "티커 + 분기",
        inputPlaceholder: "AMZN 2026Q2",
        commandTemplate: "/earnings-team {input}",
        outputFiles: [
          "reports/{티커}/{티커}-earnings-{기간}.md",
          "reports/{티커}/{티커}-earnings-{기간}-연구초안.md",
          "reports/{티커}/{티커}-earnings-{기간}-{거장}.md (4건)",
          "reports/{티커}/{티커}-earnings-{기간}-독자검토.md",
        ],
      },
      {
        title: "논제 건강도 점검",
        description: "기존 투자 논제의 각 가정을 최신 실적 데이터로 검증하고 점수를 업데이트합니다.",
        inputLabel: "종목명",
        inputPlaceholder: "Apple",
        commandTemplate: "/thesis-tracker {input} 분기검토",
        outputFiles: ["reports/{input}/{input}-thesis.md"],
      },
    ],
  },
  {
    id: "portfolio",
    title: "포트폴리오 점검",
    subtitle: "분기 1회, 실적 시즌 끝난 뒤(분기말 + 약 6주) 전체 보유를 점검합니다.",
    color: "brand",
    quarters: [
      { label: "1분기 점검", timing: "5월 중순", note: "Q1(1~3월) 실적 반영 후", dueMonth: 5, dueDay: 15 },
      { label: "2분기 점검", timing: "8월 중순", note: "Q2(4~6월) 실적 반영 후", dueMonth: 8, dueDay: 15 },
      { label: "3분기 점검", timing: "11월 중순", note: "Q3(7~9월) 실적 반영 후", dueMonth: 11, dueDay: 15 },
      { label: "4분기·연간 점검", timing: "2월 말~3월 초", note: "Q4·연간(10~12월) 실적 반영 후", dueMonth: 3, dueDay: 1 },
    ],
    steps: [
      {
        title: "전체 포트폴리오 점검",
        description: "보유 종목 밸류에이션 수집, 집중도·상관관계·리밸런싱 분석을 수행합니다.",
        inputLabel: "보유 내역 (비우면 토스 실제 보유 자동 반영)",
        inputPlaceholder: "비워 두세요 — 현금만 알려 주려면 예: Cash 20%",
        commandTemplate: "/portfolio-review {input}",
        inputOptional: true,
        outputFiles: ["reports/portfolio-latest.md"],
        requiresCli: true,
      },
      {
        title: "개별 종목 논제 확인",
        description: "각 보유 종목의 투자 논제를 최신 데이터로 검증합니다. 보유 종목마다 반복 실행합니다.",
        inputLabel: "종목명",
        inputPlaceholder: "AAPL",
        commandTemplate: "/thesis-tracker {input} 분기검토",
        outputFiles: ["reports/{input}/{input}-thesis.md"],
        outputNote: "보유 종목마다 반복 실행",
      },
    ],
  },
];
