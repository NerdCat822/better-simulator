// 워커 풀. 작업은 작게 쪼개 넣고(스윕은 설계안 몇 개 단위), 급한 작업(셀 조회 등)이 먼저 나간다.
import type { Job, JobKind, JobResult, Req, Res } from './protocol';

export class Cancelled extends Error {
  constructor() {
    super('cancelled');
    this.name = 'Cancelled';
  }
}

interface Task {
  id: number;
  job: Job;
  priority: number;
  group: string;
  resolve: (v: JobResult[JobKind]) => void;
  reject: (e: Error) => void;
}

export interface RunOpts {
  /** 숫자가 클수록 먼저 */
  priority?: number;
  /** 같은 그룹의 대기 작업을 한꺼번에 취소할 수 있다 */
  group?: string;
}

export class Pool {
  readonly size: number;
  private workers: Worker[] = [];
  private idle: number[] = [];
  private queue: Task[] = [];
  private running = new Map<number, { task: Task; w: number }>();
  private nextId = 1;
  private dead = false;

  constructor(size?: number) {
    const hc = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 4;
    this.size = size ?? Math.max(1, Math.min(8, hc - 1));
    for (let i = 0; i < this.size; i++) this.spawn(i);
  }

  private spawn(i: number): void {
    const w = new Worker(new URL('./sim.worker.ts', import.meta.url), { type: 'module' });
    w.onmessage = (e: MessageEvent<Res>): void => this.onMessage(i, e.data);
    w.onerror = (e): void => this.onCrash(i, e.message || '워커 오류');
    this.workers[i] = w;
    this.idle.push(i);
  }

  run<K extends JobKind>(job: Extract<Job, { kind: K }>, opts: RunOpts = {}): Promise<JobResult[K]> {
    if (this.dead) return Promise.reject(new Error('pool terminated'));
    return new Promise<JobResult[K]>((resolve, reject) => {
      const task: Task = {
        id: this.nextId++,
        job,
        priority: opts.priority ?? 0,
        group: opts.group ?? '',
        resolve: resolve as (v: JobResult[JobKind]) => void,
        reject,
      };
      // 우선순위가 같은 작업끼리는 넣은 순서를 지킨다
      let at = this.queue.length;
      while (at > 0 && this.queue[at - 1]!.priority < task.priority) at -= 1;
      this.queue.splice(at, 0, task);
      this.pump();
    });
  }

  /** 아직 시작하지 않은 그룹 작업을 버린다. 돌고 있는 작업은 끝까지 가지만 결과를 버리는 것은 호출한 쪽 몫 */
  cancel(group: string): void {
    const keep: Task[] = [];
    for (const t of this.queue) {
      if (t.group === group) t.reject(new Cancelled());
      else keep.push(t);
    }
    this.queue = keep;
  }

  get pending(): number {
    return this.queue.length + this.running.size;
  }

  terminate(): void {
    this.dead = true;
    for (const w of this.workers) w.terminate();
    for (const t of this.queue) t.reject(new Cancelled());
    for (const r of this.running.values()) r.task.reject(new Cancelled());
    this.queue = [];
    this.running.clear();
  }

  private pump(): void {
    while (this.idle.length > 0 && this.queue.length > 0) {
      const w = this.idle.pop()!;
      const task = this.queue.shift()!;
      this.running.set(task.id, { task, w });
      const req: Req = { id: task.id, job: task.job };
      this.workers[w]!.postMessage(req);
    }
  }

  private onMessage(w: number, res: Res): void {
    const r = this.running.get(res.id);
    this.running.delete(res.id);
    this.idle.push(w);
    if (r) {
      if (res.ok) r.task.resolve(res.result);
      else r.task.reject(new Error(res.error));
    }
    this.pump();
  }

  private onCrash(w: number, message: string): void {
    // 죽은 워커가 쥐고 있던 작업을 실패로 돌리고 새 워커로 바꾼다
    for (const [id, r] of this.running) {
      if (r.w === w) {
        this.running.delete(id);
        r.task.reject(new Error(message));
      }
    }
    if (this.dead) return;
    this.workers[w]?.terminate();
    this.idle = this.idle.filter((x) => x !== w);
    this.spawn(w);
    this.pump();
  }
}

let shared: Pool | null = null;

export function pool(): Pool {
  if (!shared) shared = new Pool();
  return shared;
}
