import { defineConfig } from 'vitest/config';

// 엔진 가정치를 손볼 때 쓰는 보정 리포트. `npm run calibrate`
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/calibrate.report.ts'],
    testTimeout: 600_000,
  },
});
