// 메인 스레드 ↔ 시뮬레이션 워커 메시지 규약.
import type { BizType, CellDetail, Chunk, Design, DesignEval, FamilyFan, ScoutPart, Site, VerifyReport, Vet } from '../engine';

export type Job =
  | { kind: 'sweep'; site: Site; seed: number; f0: number; f1: number }
  | { kind: 'inspect'; site: Site; seed: number; f: number; scn: number }
  | { kind: 'fan'; site: Site; seed: number; f: number }
  | { kind: 'evaluate'; site: Site; seed: number; design: Design }
  | { kind: 'verify'; site: Site; seed: number; design: Design }
  | { kind: 'scout'; site: Site; seed: number; biz: BizType; fams: number[] }
  | { kind: 'vet'; site: Site; seed: number; f: number };

export interface JobResult {
  sweep: { chunk: Chunk; ms: number };
  inspect: CellDetail;
  fan: FamilyFan;
  evaluate: DesignEval;
  verify: VerifyReport;
  scout: ScoutPart;
  vet: Vet;
}

export type JobKind = Job['kind'];

export interface Req {
  id: number;
  job: Job;
}

export type Res = { id: number; ok: true; result: JobResult[JobKind] } | { id: number; ok: false; error: string };
