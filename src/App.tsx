import { Suspense, lazy } from 'react';
import { BIZ, BIZ_ORDER } from './engine';
import { pct, wonShort } from './lib/format';
import { useApp } from './state/store';
import type { TabId } from './state/store';
import { BriefBar } from './ui/BriefBar';
import { DistrictTab } from './ui/DistrictTab';
import { LabTab } from './ui/LabTab';
import { WaferTab } from './ui/WaferTab';

// 3D(Three.js)는 덩치가 커서 처음 필요할 때 따로 받는다
const OrbitTab = lazy(() => import('./ui/OrbitTab').then((m) => ({ default: m.OrbitTab })));

const TABS: Array<{ id: TabId; no: string; name: string }> = [
  { id: 0, no: '01', name: '3D 궤도 · 1만 스웜' },
  { id: 1, no: '02', name: '1만 가게 웨이퍼' },
  { id: 2, no: '03', name: '상권 연결 · 수익' },
  { id: 3, no: '04', name: 'Before / After 실험실' },
];

/** AI 추천 모드에서 업종을 고르는 동안 보여 주는 정찰 현황 */
function ScoutStage() {
  const scout = useApp((s) => s.scout);
  const district = useApp((s) => s.site.district);
  return (
    <div className="empty">
      <div className="scout-card">
        <div className="sheet-head">
          <span className="spin" />
          <h3>{district.name}에서 업종 4종을 먼저 열어 보는 중</h3>
          <span className="sp" />
          <span className="note num">
            {scout.done}/{scout.total}
          </span>
        </div>
        <div className="sheet-body tight sub">업종마다 설계안 30개 × 위기 20종을 돌려 생존율이 가장 높은 업종을 고릅니다.</div>
        {BIZ_ORDER.map((b) => {
          const row = scout.rows.find((r) => r.biz === b);
          return (
            <div className="scout-row" key={b}>
              <b>{BIZ[b].name}</b>
              {row ? (
                <div className="bar">
                  <i style={{ width: `${Math.round(row.survA * 100)}%` }} />
                </div>
              ) : (
                <div className="pending" />
              )}
              <span className="num" style={{ textAlign: 'right' }}>
                {row ? pct(row.survA) : '…'}
              </span>
              {row ? (
                <span className="sub" style={{ gridColumn: '2 / -1', marginTop: -4 }}>
                  원안 {pct(row.survB)} → 제안안 {pct(row.survA)} · 36개월 누적 중앙값 {wonShort(row.medCumA, true)}
                </span>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function App() {
  const tab = useApp((s) => s.tab);
  const setTab = useApp((s) => s.setTab);
  const scouting = useApp((s) => s.scouting);
  return (
    <div className="app">
      <BriefBar />
      <nav className="tabs" aria-label="화면">
        {TABS.map((t) => (
          <button type="button" key={t.id} className={`tab${tab === t.id ? ' on' : ''}`} onClick={() => setTab(t.id)} aria-current={tab === t.id ? 'page' : undefined}>
            <span className="no">{t.no}</span>
            {t.name}
          </button>
        ))}
        <div className="tabs-note">
          <span className="sample-flag" title="상권·원가·임대 수치는 실제 통계가 아니라 모델용 가정치입니다. README의 ‘가정과 한계’를 참고하세요.">
            ⚠ 샘플 상권 데이터(가정치) — 실제 통계 아님
          </span>
        </div>
      </nav>
      <main className={`stage${tab === 2 ? ' scroll' : ''}`}>
        {scouting ? (
          <ScoutStage />
        ) : tab === 0 ? (
          <Suspense
            fallback={
              <div className="empty">
                <span className="spin" />
              </div>
            }
          >
            <OrbitTab />
          </Suspense>
        ) : tab === 1 ? (
          <WaferTab />
        ) : tab === 2 ? (
          <DistrictTab />
        ) : (
          <LabTab />
        )}
      </main>
    </div>
  );
}
