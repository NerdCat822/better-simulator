/// <reference lib="webworker" />
// 시뮬레이션 워커 — 엔진을 그대로 불러 무거운 계산을 메인 스레드 밖에서 돌린다.
import { evaluateDesign, inspectCell, inspectFamily, runRange, scoutPart, verifyDesign, vetFamily } from '../engine';
import type { Job, JobKind, JobResult, Req, Res } from './protocol';

const ctx = self as unknown as DedicatedWorkerGlobalScope;

function run(job: Job): { result: JobResult[JobKind]; transfer: Transferable[] } {
  switch (job.kind) {
    case 'sweep': {
      const t0 = performance.now();
      const chunk = runRange(job.site, job.seed, job.f0, job.f1);
      return {
        result: { chunk, ms: performance.now() - t0 },
        transfer: [chunk.u8.buffer, chunk.f32.buffer, chunk.acts.buffer, chunk.fam.buffer],
      };
    }
    case 'inspect':
      return { result: inspectCell(job.site, job.seed, job.f, job.scn), transfer: [] };
    case 'fan': {
      const fan = inspectFamily(job.site, job.seed, job.f);
      return { result: fan, transfer: [fan.cumA.buffer, fan.cumB.buffer] };
    }
    case 'evaluate':
      return { result: evaluateDesign(job.site, job.design, job.seed), transfer: [] };
    case 'verify':
      return { result: verifyDesign(job.site, job.design, job.seed), transfer: [] };
    case 'scout':
      return { result: scoutPart(job.site, job.biz, job.seed, job.fams), transfer: [] };
    case 'vet':
      return { result: vetFamily(job.site, job.seed, job.f), transfer: [] };
  }
}

ctx.onmessage = (e: MessageEvent<Req>): void => {
  const { id, job } = e.data;
  try {
    const { result, transfer } = run(job);
    const res: Res = { id, ok: true, result };
    ctx.postMessage(res, transfer);
  } catch (err) {
    const res: Res = { id, ok: false, error: err instanceof Error ? `${err.message}\n${err.stack ?? ''}` : String(err) };
    ctx.postMessage(res);
  }
};
