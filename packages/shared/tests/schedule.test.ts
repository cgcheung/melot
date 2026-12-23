import { describe, expect, it } from 'vitest';
import {
  SCHEDULE_MAX_HORIZON_MS,
  SCHEDULE_MIN_LEAD_MS,
  toDatetimeLocalValue,
  validateScheduleTime,
} from '../src/index';

// 注入固定基准时间，保证确定性（UTC 2026-12-22 08:00:00）
const NOW = new Date('2026-12-22T08:00:00Z');

describe('validateScheduleTime 格式与合法性', () => {
  it('接受带 +08:00 偏移的未来时间并保持字面墙上时间', () => {
    const result = validateScheduleTime('2026-12-23T19:30:00+08:00', NOW);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.date).toBe('2026-12-23');
    expect(result.time).toBe('19:30');
    expect(result.datetime).toBe('2026-12-23 19:30');
    // 2026-12-23T19:30+08:00 == 2026-12-23T11:30Z
    expect(result.timestamp).toBe(Date.parse('2026-12-23T11:30:00Z'));
  });

  it('接受 UTC Z 串与本地 YYYY-MM-DDTHH:mm 串', () => {
    const z = validateScheduleTime('2026-12-23T11:30:00Z', NOW);
    expect(z.ok).toBe(true);
    if (z.ok) {
      expect(z.date).toBe('2026-12-23');
      expect(z.time).toBe('11:30');
    }
    const local = validateScheduleTime('2026-12-23T19:30', NOW);
    expect(local.ok).toBe(true);
    if (local.ok) {
      expect(local.date).toBe('2026-12-23');
      expect(local.time).toBe('19:30');
      expect(local.datetime).toBe('2026-12-23 19:30');
    }
  });

  it('接受 ±HHmm 紧凑偏移与带秒/毫秒格式', () => {
    const compact = validateScheduleTime('2026-12-23T19:30:00+0800', NOW);
    expect(compact.ok).toBe(true);
    const millis = validateScheduleTime('2026-12-23T19:30:00.000+08:00', NOW);
    expect(millis.ok).toBe(true);
  });

  it('拒绝非法格式', () => {
    for (const bad of ['not-a-date', '2026/12/23 19:30', '2026-12-23', '19:30']) {
      const result = validateScheduleTime(bad, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('格式');
    }
    for (const empty of ['', '   ']) {
      expect(validateScheduleTime(empty, NOW).ok).toBe(false);
    }
  });

  it('拒绝日期溢出（2 月 30 日）而非滚存到 3 月', () => {
    for (const bad of ['2026-02-30T19:30', '2026-02-30T19:30:00+08:00', '2026-13-01T10:00']) {
      const result = validateScheduleTime(bad, NOW);
      expect(result.ok).toBe(false);
    }
  });
});

describe('validateScheduleTime 未来时间窗口（≥5min 且 ≤14天）', () => {
  it('过去时间被拒绝', () => {
    const result = validateScheduleTime('2026-12-22T07:00:00Z', NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain('5 分钟');
  });

  it('提前量不足 5 分钟被拒绝，恰好 5 分钟通过', () => {
    const tooSoon = new Date(NOW.getTime() + SCHEDULE_MIN_LEAD_MS - 1000);
    expect(validateScheduleTime(tooSoon.toISOString(), NOW).ok).toBe(false);
    const exactly = new Date(NOW.getTime() + SCHEDULE_MIN_LEAD_MS);
    expect(validateScheduleTime(exactly.toISOString(), NOW).ok).toBe(true);
  });

  it('超过 14 天被拒绝，恰好 14 天通过', () => {
    const tooFar = new Date(NOW.getTime() + SCHEDULE_MAX_HORIZON_MS + 1000);
    expect(validateScheduleTime(tooFar.toISOString(), NOW).ok).toBe(false);
    if (validateScheduleTime(tooFar.toISOString(), NOW).ok === false) {
      const r = validateScheduleTime(tooFar.toISOString(), NOW);
      if (!r.ok) expect(r.error).toContain('14 天');
    }
    const edge = new Date(NOW.getTime() + SCHEDULE_MAX_HORIZON_MS);
    expect(validateScheduleTime(edge.toISOString(), NOW).ok).toBe(true);
  });

  it('默认 now 为当前时间：now+2h 合法、now-1h 非法', () => {
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000);
    expect(validateScheduleTime(future.toISOString()).ok).toBe(true);
    const past = new Date(Date.now() - 60 * 60 * 1000);
    expect(validateScheduleTime(past.toISOString()).ok).toBe(false);
  });
});

describe('toDatetimeLocalValue', () => {
  it('输出本地 YYYY-MM-DDTHH:mm', () => {
    const date = new Date(2026, 11, 23, 19, 30, 0);
    expect(toDatetimeLocalValue(date)).toBe('2026-12-23T19:30');
  });
});