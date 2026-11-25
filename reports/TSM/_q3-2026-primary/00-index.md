# TSM 3Q26 실적 1차 자료 색인 (팀 리드 1회 수집 · 2026-11-06)

> 에이전트는 이 폴더 파일을 **먼저 읽고**, 여기 없는 것만 추가 조사한다. 같은 자료를 다시 긁지 않는다.

## 자료 확보 등급: **B** (주석 미발간)

| 자료 | 상태 | 파일 / URL | 신뢰도 상한 |
|---|---|---|---|
| 실적발표 (SEC 6-K Ex) | ✅ 원문 | https://www.sec.gov/Archives/edgar/data/0001046179/000104617926000726/a3q26e_withguidancexfinal.htm | 🟢 |
| 3Q26 Management Report (IR 원문) | ✅ 원문 | `management-report-3Q26.txt` (pdftotext -layout 추출) | 🟢 (회사 원문) |
| 3Q26 요약 연결재무제표 (BS·IS·CF, **Unaudited · 주석 없음**) | ✅ 원문 | `fs-3Q26.txt` — ⚠️ 레이아웃 추출이라 **열이 어긋난 줄이 있다.** 숫자는 행 합계로 검산해서 쓴다 | 🟢 |
| 어닝콜 전문 (LSEG StreetEvents 편집본, TSMC IR 게시) | ✅ 전문 | `transcript-3Q26.txt` | 🟢 발언 인용 가능 |
| 분기 재무제표 **주석**(공정가치 레벨·우발부채·관련당사자·세그먼트 자산) | ❌ 미발간 (보통 11월 중순 6-K) | — | ⬛ 추정 금지 |
| 직전 분기(2Q26) 콜 | 미수집 — 필요 에이전트만 https://investor.tsmc.com/english/quarterly-results/2026/q2 | | |
| 연간 기준선 | `reports/TSM/_data.md` (SEC XBRL, FY2024까지 · TWD) | | 🟢 |
| 10-23 `/investment-team` 갱신본 | `reports/TSM/FinalReport.md` · 논제 `reports/TSM/TSM-thesis.md` §I | | |
| 최근 주가 원인 | `reports/TSM/TSM-news-20261106.md` (11-05 −10.78%, 선거발 섹터 투매, TSMC 고유 이벤트 0) | | |

## 핵심 사실 (원문 확인 완료 — 그대로 써도 된다 🟢)

- 매출 NT$1,494.24B (+17.6% QoQ · +50.9% YoY) / US$46.72B (+16.2% QoQ · +41.2% YoY) — 3Q 가이던스 상단 초과
- GM 66.4% (2Q 67.7% · 3Q25 59.5%) — "primarily due to margin dilution from 2-nanometer ramp"
- OM 58.7% (2Q 60.3%) · 순이익률 51.1% · OPEX 7.8%
- 순이익 NT$763.06B (+8.0% QoQ · +68.7% YoY) · EPS NT$29.43 · ADR $4.60
- 영업외 이익 NT$34.59B (2Q NT$95.83B — 2Q는 기타손익이 컸다 → 2Q 순이익 기저가 높았던 이유)
- 법인세 NT$147.70B (실효세율 약 16.2%; 2Q 18.0%)
- 웨이퍼 출하 4,476k (12인치 환산, +3.2% QoQ · +9.6% YoY) → **매출 +50.9% YoY 대부분이 물량이 아닌 믹스·가격**
- 노드: N2 8% · N3 33% · N5 28% · N7 10% → 첨단 79%
- 플랫폼: HPC 68% (+22% QoQ) · 스마트폰 21% (+10%) · IoT 4% (+5%) · 자동차 4% (+23%) · DCE 1% (−12%)
- 영업현금흐름 NT$919.8B · PP&E 취득 NT$443.2B → FCF 약 NT$476.6B · 배당 지급 NT$155.6B
- D&A NT$220.2B (2Q 198.5B)
- 현금·유가증권 NT$4T / US$126B · 현금성 NT$3.62T
- AR 일수 28일(−1) · 재고 일수 82일(−5)
- 🔴 정정(팀 리드, 버핏 검산 수용): 매출채권 NT$483.6B(+57.1% YoY · +9.7% QoQ) · 재고 NT$427.75B(+48.2% YoY · **+11.0% QoQ — 재고 금액은 늘었고 일수만 줄었다**) · 기타유동 NT$156.6B. 유동자산 5항목 합 = 5,084.9B 일치
- 🔴 정정: R&D NT$88.98B(**6.0%**) · SG&A NT$27.45B(1.8%) · OPEX 합 7.8% (멍거 지적, MR 원문 확인)
- capex 3Q US$13.8B · FY26 US$60~64B 유지 · "2026~2028 capex significantly higher than the past three years"
- 4Q26 가이던스: 매출 US$52.3~54.3B (+14% QoQ · +58% YoY 중간값) · GM 65~67% · OM 56.5~58.5% · 환율 31.8
- FY26 USD 매출 성장 ~44% (상향)
- 해외팹 GM 희석: FY26 ~2% → "3% to 4% in the next few years"
- AI 가속기 CAGR(2024~29, 좁은 정의) "mid- to high 50s" — CEO: "it probably will be higher"
- N2 패밀리 캐파 2027 2배 이상 · A14 리스크 2027 / 양산 2028 · 아리조나 2팹 양산 3Q27(앞당김) · 텍사스 평가 · Terafab 논의
- CEO 신중 발언: "consumer and price-sensitive end market segments are being challenged due to ... rising component prices ... we are being prudent in our business planning going into 2027"

## 보유·가격 상태

- **보유: 1주** (토스 체결 2026-10-23 · $414.79) — 보유 종목이다
- 주가: 11-05 종가 **$353.10** (10-22 $412.35 · 11-04 $395.75) · 11-05 −10.78% (SOX −12.25%)
- 판단 기록부 최신 콜: 10-23 `/investment-team` `buy` · IV $488.95 · 모닝스타 $534 · T1 · MOS 10%
  · 래더 1차 ≤$440 (25%) / 2차 ≤$416 (30%) / 3차 ≤$372 (45%) · 추격금지 >$489 · 건강도 9/10
- IV 방법(§I): FY26E ADR EPS $17.50 · 성장 26/20/6% · PER 26.9/20.6/13.2x (로컬 10년 분포 × ADR 1.08) · 25/50/25 · ÷1.08³
