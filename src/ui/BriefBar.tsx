// 상단 입력 바 — 주소 · 예산 · 면적 · 업종, 그리고 1만 회 실행 상태.
import { useEffect, useRef, useState } from 'react';
import { BRAND } from '../brand';
import { ADDRESS_EXAMPLES, BIZ, BIZ_ORDER, DISTRICTS, PY, recommendBiz } from '../engine';
import type { District } from '../engine';
import { int, won } from '../lib/format';
import { N_FAM, N_SCN, useApp } from '../state/store';
import { NumField, josa } from './common';

function AddressField() {
  const address = useApp((s) => s.address);
  const matches = useApp((s) => s.matches);
  const district = useApp((s) => s.site.district);
  const setAddress = useApp((s) => s.setAddress);
  const pickDistrict = useApp((s) => s.pickDistrict);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: PointerEvent): void => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', close);
    return () => window.removeEventListener('pointerdown', close);
  }, [open]);

  const typed = address.trim().length > 0;
  const list: Array<{ d: District; via?: string }> = typed ? matches.map((m) => ({ d: m.district, via: m.via })) : DISTRICTS.map((d) => ({ d }));
  const top = matches[0];
  const matched = typed && top && top.district.id === district.id;

  return (
    <div className="field grow" ref={box}>
      <label className="cap" htmlFor="addr">
        <span className="code">01</span>후보지 주소
      </label>
      <div className="field-row">
        <input
          id="addr"
          className="inp"
          autoComplete="off"
          placeholder={`예: ${ADDRESS_EXAMPLES[0]}`}
          value={address}
          onChange={(e) => {
            setAddress(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setOpen(false);
            if (e.key === 'Enter' && list[0]) {
              pickDistrict(list[0].d.id);
              setOpen(false);
              (e.target as HTMLInputElement).blur();
            }
          }}
        />
      </div>
      <div className="hint">
        {typed && !top ? (
          <>일치하는 상권이 없어요 — 아래 목록에서 골라 주세요 · 지금 <b>{district.name}</b></>
        ) : (
          <>
            상권 <b>{district.name}</b> · {district.gu} · {district.kind}
            {matched && top ? ` · ‘${top.via}’로 찾음` : ''}
          </>
        )}
      </div>
      {open && (
        <div className="pop" role="listbox" aria-label="상권 목록">
          <div className="pop-head">{typed ? (list.length > 0 ? `주소와 맞는 상권 ${list.length}곳` : '맞는 상권이 없습니다. 동·길·역 이름으로 다시 적어 보세요.') : `샘플 상권 ${DISTRICTS.length}곳 (가정치) — 주소를 적으면 동·길·역 이름으로 찾습니다`}</div>
          {list.map(({ d, via }) => (
            <button
              type="button"
              key={d.id}
              className={`pop-item${d.id === district.id ? ' on' : ''}`}
              role="option"
              aria-selected={d.id === district.id}
              onClick={() => {
                pickDistrict(d.id);
                setOpen(false);
              }}
            >
              <span className="t">{d.name}</span>
              <span className="r">
                평일 {int(d.footWeekday)}명 · 평당 {int(d.rentPerPy)}만
              </span>
              <span className="s">
                {d.gu} · {d.kind}
                {via ? ` · ‘${via}’ 일치` : ''} — {d.note}
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function BizField() {
  const biz = useApp((s) => s.site.biz);
  const bizMode = useApp((s) => s.bizMode);
  const scouting = useApp((s) => s.scouting);
  const scout = useApp((s) => s.scout);
  const setBiz = useApp((s) => s.setBiz);
  const setBizAuto = useApp((s) => s.setBizAuto);
  const rec = scout.phase === 'done' ? recommendBiz(scout.rows) : null;
  return (
    <div className="field">
      <span className="cap">
        <span className="code">04</span>업종
      </span>
      <div className="field-row">
        <div className="seg" role="group" aria-label="업종">
          <button type="button" className={bizMode === 'auto' ? 'on' : ''} onClick={setBizAuto} title="업종 4종을 먼저 정찰해 생존율이 가장 높은 업종으로 돌립니다">
            {scouting ? <span className="spin" style={{ width: 10, height: 10, borderTopColor: 'currentColor' }} /> : null}
            AI 추천
          </button>
          {BIZ_ORDER.map((b) => (
            <button type="button" key={b} className={!scouting && biz === b ? 'on' : ''} onClick={() => setBiz(b)}>
              {BIZ[b].name}
              {rec === b ? <span className="tag-ai">추천</span> : null}
            </button>
          ))}
        </div>
      </div>
      <div className="hint">
        {scouting
          ? `업종 4종을 정찰하는 중 ${scout.done}/${scout.total}`
          : rec
            ? bizMode === 'auto'
              ? `정찰 결과 생존율이 가장 높은 ${josa(BIZ[rec].name, '으로', '로')} 진행`
              : rec === biz
                ? '정찰 결과와 같은 업종입니다'
                : `정찰 추천은 ${BIZ[rec].name} — 직접 고른 업종으로 진행`
            : scout.phase === 'running'
              ? `업종 비교 정찰 중 ${scout.done}/${scout.total}`
              : '직접 고르거나 AI 추천에 맡기세요'}
      </div>
    </div>
  );
}

function RunBlock() {
  const sweep = useApp((s) => s.sweep);
  const scouting = useApp((s) => s.scouting);
  const scout = useApp((s) => s.scout);
  const startSweep = useApp((s) => s.startSweep);
  const stopSweep = useApp((s) => s.stopSweep);
  const total = N_FAM * N_SCN;
  const done = (sweep.result?.nDone ?? 0) * N_SCN;

  if (scouting) {
    return (
      <div className="run" aria-live="polite">
        <div className="run-top">
          <span className="cap">업종 정찰</span>
          <span className="sub">4개 업종 × 설계 30개</span>
        </div>
        <div className="meter">
          <i style={{ width: `${scout.total > 0 ? (100 * scout.done) / scout.total : 0}%` }} />
        </div>
        <div className="sub">끝나면 추천 업종으로 1만 회를 바로 돌립니다</div>
      </div>
    );
  }
  if (sweep.phase === 'running') {
    return (
      <div className="run" aria-live="polite">
        <div className="run-top">
          <span className="run-count">
            {int(done)} <small>/ {int(total)} 회 개업</small>
          </span>
          <button type="button" className="btn small ghost" onClick={stopSweep}>
            중지
          </button>
        </div>
        <div className="meter">
          <i style={{ width: `${(100 * done) / total}%` }} />
        </div>
        <div className="sub">워커 {sweep.workers}개가 설계안 500개 × 위기 20종을 돌리는 중</div>
      </div>
    );
  }
  if (sweep.phase === 'done') {
    return (
      <div className="run">
        <div className="run-top">
          <span className="run-count">
            {int(total)} <small>회 완료 · {(sweep.ms / 1000).toFixed(1)}초</small>
          </span>
          <button type="button" className="btn small" onClick={() => startSweep(true)} title="설계안 표본과 난수를 바꿔 다시 돌립니다">
            새 시드로 다시
          </button>
        </div>
        <div className="meter done">
          <i style={{ width: '100%' }} />
        </div>
        <div className="sub">워커 {sweep.workers}개 · 같은 입력이면 같은 결과가 나옵니다</div>
      </div>
    );
  }
  return (
    <div className="run">
      <div className="run-top">
        <span className="sub">{sweep.phase === 'error' ? `오류: ${sweep.error}` : done > 0 ? `${int(done)}회에서 멈춤` : '아직 돌리지 않았습니다'}</span>
        <button type="button" className="btn primary" onClick={() => startSweep(false)}>
          1만 번 열어 보기
        </button>
      </div>
      <div className="meter">
        <i style={{ width: `${(100 * done) / total}%` }} />
      </div>
      <div className="sub">설계안 500개 × 위기 20종 = 1만 시나리오</div>
    </div>
  );
}

export function BriefBar() {
  const site = useApp((s) => s.site);
  const setSite = useApp((s) => s.setSite);
  return (
    <header className="brief">
      <div className="brand">
        <div className="brand-mark" aria-hidden="true">
          {BRAND.mark}
        </div>
        <div>
          <div className="brand-name">{BRAND.name}</div>
          <div className="brand-sub">{BRAND.ko} · 1만 번의 가상 개업</div>
        </div>
      </div>
      <AddressField />
      <div className="field">
        <span className="cap">
          <span className="code">02</span>창업 예산
        </span>
        <div className="field-row">
          <NumField value={site.budget} min={3000} max={100000} step={500} label="창업 예산(만원)" onCommit={(v) => setSite({ budget: v })} />
          <span className="unit">만원</span>
        </div>
        <div className="hint">= {won(site.budget)} · 보증금·권리금 포함</div>
      </div>
      <div className="field">
        <span className="cap">
          <span className="code">03</span>전용 면적
        </span>
        <div className="field-row">
          <NumField value={site.areaPy} min={6} max={60} step={1} label="전용 면적(평)" width={44} onCommit={(v) => setSite({ areaPy: v })} />
          <span className="unit">평</span>
        </div>
        <div className="hint">≈ {(site.areaPy * PY).toFixed(1)}㎡ · 1층 기준</div>
      </div>
      <BizField />
      <RunBlock />
    </header>
  );
}
