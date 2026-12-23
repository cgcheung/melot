/**
 * 定时发布时间校验与格式化（纯函数，前后端共用）。
 *
 * 安全/合法性红线：
 * - 统一以 ISO 8601 字符串传输（带时区偏移 / UTC `Z` / 本地 `YYYY-MM-DDTHH:mm`）。
 * - 定时时间必须是未来时间：至少晚于基准 `now + 5 分钟`，且不超过 `now + 14 天`。
 * - 单测可注入基准时间 `now` 以获得确定性结果。
 */

/** 定时时间最小提前量：5 分钟。 */
export const SCHEDULE_MIN_LEAD_MS = 5 * 60 * 1000;
/** 定时时间最大跨度：14 天。 */
export const SCHEDULE_MAX_HORIZON_MS = 14 * 24 * 60 * 60 * 1000;

export interface ScheduleTimeParts {
  /** YYYY-MM-DD */
  date: string;
  /** HH:mm */
  time: string;
  /** YYYY-MM-DD HH:mm */
  datetime: string;
  /** 解析出的绝对时间戳（毫秒）。 */
  timestamp: number;
}

export type ScheduleTimeValidation =
  | ({ ok: true } & ScheduleTimeParts)
  | { ok: false; error: string };

const pad = (value: number): string => String(value).padStart(2, '0');

/**
 * 解析 ISO 8601 时间串的「字面」年月日时分秒与时区偏移。
 * 支持：`YYYY-MM-DDTHH:mm`、`YYYY-MM-DDTHH:mm:ss`、`...Z`、`...±HH:mm` / `...±HHmm`。
 * 非法格式返回 null。
 */
function parseLiteral(
  input: string,
): { y: number; mo: number; d: number; h: number; mi: number; s: number; offsetMin: number | null } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(
    input.trim(),
  );
  if (!match) return null;
  const [, ys, mos, ds, hs, mis, ss, zone] = match;
  const y = Number(ys);
  const mo = Number(mos);
  const d = Number(ds);
  const h = Number(hs);
  const mi = Number(mis);
  const s = ss ? Number(ss) : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  let offsetMin: number | null = null;
  if (zone && zone !== 'Z') {
    const sign = zone.startsWith('-') ? -1 : 1;
    const digits = zone.slice(1).replace(':', '');
    const oh = Number(digits.slice(0, 2));
    const om = Number(digits.slice(2, 4));
    if (oh > 23 || om > 59) return null;
    offsetMin = sign * (oh * 60 + om);
  } else if (zone === 'Z') {
    offsetMin = 0;
  }
  return { y, mo, d, h, mi, s, offsetMin };
}

/**
 * 校验并格式化定时时间。
 * - 格式非法 / 非未来 / 提前量不足 5 分钟 / 超过 14 天 → 返回清晰中文错误；
 * - 合法 → 返回字面 `{ date, time, datetime }`（保持时间串自身时区的「墙上时间」，
 *   不做跨时区换算，确保填入平台的时间与用户所见一致）与绝对时间戳。
 *
 * `now` 可注入基准时间（默认 `new Date()`），便于确定性单测。
 */
export function validateScheduleTime(scheduledAt: string, now: Date = new Date()): ScheduleTimeValidation {
  if (typeof scheduledAt !== 'string' || scheduledAt.trim().length === 0) {
    return { ok: false, error: '定时时间不能为空，请选择一个未来的发布日期时间。' };
  }
  const literal = parseLiteral(scheduledAt);
  if (!literal) {
    return {
      ok: false,
      error: `定时时间格式非法「${scheduledAt}」：请使用 ISO 8601（如 2026-12-23T19:30:00+08:00）或 YYYY-MM-DDTHH:mm。`,
    };
  }
  const { y, mo, d, h, mi, s, offsetMin } = literal;

  // 构造绝对时间戳，并做「字面分量回环校验」杜绝 2026-02-30 之类的日期溢出滚存。
  let timestamp: number;
  if (offsetMin === null) {
    // 本地时间串：按本机时区解释
    const local = new Date(y, mo - 1, d, h, mi, s);
    if (
      local.getFullYear() !== y ||
      local.getMonth() !== mo - 1 ||
      local.getDate() !== d ||
      local.getHours() !== h ||
      local.getMinutes() !== mi ||
      local.getSeconds() !== s
    ) {
      return { ok: false, error: `定时时间「${scheduledAt}」不是合法日期（例如不存在 2 月 30 日）。` };
    }
    timestamp = local.getTime();
  } else {
    // 带时区偏移：先按 UTC 构造字面时间，再减去偏移得到绝对时间戳
    const asUtc = Date.UTC(y, mo - 1, d, h, mi, s);
    const probe = new Date(asUtc);
    if (
      probe.getUTCFullYear() !== y ||
      probe.getUTCMonth() !== mo - 1 ||
      probe.getUTCDate() !== d ||
      probe.getUTCHours() !== h ||
      probe.getUTCMinutes() !== mi ||
      probe.getUTCSeconds() !== s
    ) {
      return { ok: false, error: `定时时间「${scheduledAt}」不是合法日期（例如不存在 2 月 30 日）。` };
    }
    timestamp = asUtc - offsetMin * 60 * 1000;
  }

  if (Number.isNaN(timestamp)) {
    return { ok: false, error: `定时时间「${scheduledAt}」无法解析为合法日期。` };
  }

  const nowMs = now.getTime();
  if (Number.isNaN(nowMs)) {
    return { ok: false, error: '基准时间 now 非法，无法校验定时时间。' };
  }
  const earliest = nowMs + SCHEDULE_MIN_LEAD_MS;
  const latest = nowMs + SCHEDULE_MAX_HORIZON_MS;
  if (timestamp < earliest) {
    return {
      ok: false,
      error: '定时时间必须至少晚于当前时间 5 分钟，请选择一个更靠后的未来时间。',
    };
  }
  if (timestamp > latest) {
    return { ok: false, error: '定时时间不能超过 14 天，请选择 14 天以内的未来时间。' };
  }

  const date = `${y}-${pad(mo)}-${pad(d)}`;
  const time = `${pad(h)}:${pad(mi)}`;
  return { ok: true, date, time, datetime: `${date} ${time}`, timestamp };
}

/** 将 Date 格式化为原生 `<input type="datetime-local">` 所需的本地 `YYYY-MM-DDTHH:mm` 值。 */
export function toDatetimeLocalValue(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}