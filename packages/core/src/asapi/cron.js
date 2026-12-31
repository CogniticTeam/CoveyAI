// Five-field cron parsing and matching, and wall-clock parts in a time zone. No state, no I/O.

// ---------------- cron 解析 / 匹配 ----------------

const FIELD_BOUNDS = [
  [0, 59], // minute
  [0, 23], // hour
  [1, 31], // day of month
  [1, 12], // month
  [0, 6],  // day of week（0=周日；兼容写法 7 → 0）
];

/** 解析单个 cron 字段为数值集合。非法时抛 Error（中文信息）。 */
function parseField(raw, min, max, label) {
  const out = new Set();
  for (const part of String(raw).split(',')) {
    let step = 1;
    let body = part;
    if (body.includes('/')) {
      const [b, s] = body.split('/');
      if (!/^\d+$/.test(s)) throw new Error(`${label}：步长 "${s}" 非法`);
      step = Number(s);
      if (step < 1) throw new Error(`${label}：步长必须 ≥ 1`);
      body = b;
    }
    let lo = min, hi = max;
    if (body !== '*') {
      if (body.includes('-')) {
        const [a, b] = body.split('-');
        if (!/^\d+$/.test(a) || !/^\d+$/.test(b)) throw new Error(`${label}：范围 "${body}" 非法`);
        lo = Number(a); hi = Number(b);
      } else {
        if (!/^\d+$/.test(body)) throw new Error(`${label}："${body}" 不是合法值`);
        lo = Number(body); hi = lo;
      }
      if (lo < min || hi > max || lo > hi) throw new Error(`${label}：值超出范围 ${min}-${max}`);
    }
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return out;
}

/** 校验 5 段 cron；非法抛错。 */
export function validateCron(expr) {
  const seg = String(expr ?? '').trim().split(/\s+/);
  if (seg.length !== 5) throw new Error('cron 表达式必须为 5 段（分 时 日 月 周）');
  const labels = ['分钟', '小时', '日期', '月份', '星期'];
  seg.forEach((s, i) => parseField(s, FIELD_BOUNDS[i][0], FIELD_BOUNDS[i][1], labels[i]));
}

/**
 * 标准 cron 语义匹配。parts：{minute,hour,day,month,dow}（均为时区下的本地值）。
 * 日期与星期同时被限制（都不是 *）时取「或」，其余取「与」（vixie cron 行为）。
 */
export function cronMatches(expr, parts) {
  const seg = String(expr).trim().split(/\s+/);
  if (seg.length !== 5) return false;
  let fields;
  try {
    fields = seg.map((s, i) => parseField(s, FIELD_BOUNDS[i][0], FIELD_BOUNDS[i][1], ''));
  } catch { return false; }
  const [minutes, hours, doms, months, dows] = fields;
  if (fields[4].has(7)) { fields[4].delete(7); fields[4].add(0); }
  if (!minutes.has(parts.minute) || !hours.has(parts.hour) || !months.has(parts.month)) return false;
  const domMatch = doms.has(parts.day);
  const dowMatch = dows.has(parts.dow);
  const domRestricted = seg[2] !== '*';
  const dowRestricted = seg[4] !== '*';
  return (domRestricted && dowRestricted) ? (domMatch || dowMatch) : (domMatch && dowMatch);
}

/** The five fields as sets of numbers, for computing due times. Throws on an expression that is not valid. */
export function cronFields(expr) {
  const seg = String(expr ?? '').trim().split(/\s+/);
  if (seg.length !== 5) throw new Error('cron 表达式必须为 5 段（分 时 日 月 周）');
  const [minutes, hours, days, months, weekdays] = seg.map((s, i) => parseField(s, FIELD_BOUNDS[i][0], FIELD_BOUNDS[i][1], ''));
  return { minutes, hours, days, months, weekdays, dayLimited: seg[2] !== '*', weekdayLimited: seg[4] !== '*' };
}

const formatters = new Map(); // making one is slow, and due times ask for many
function formatterFor(timeZone) {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone, hour12: false,
      year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: 'numeric', weekday: 'short',
    });
    formatters.set(timeZone, formatter);
  }
  return formatter;
}

const WEEKDAY_TO_NUM = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** 取某时刻在指定时区下的 cron 时间部件。时区非法时回退 UTC。 */
export function tzParts(date, timeZone) {
  let formatter;
  try { formatter = formatterFor(timeZone); } catch { formatter = formatterFor('UTC'); }
  const out = formatter.formatToParts(date);
  const map = {};
  for (const p of out) if (p.type !== 'literal') map[p.type] = p.value;
  const hour = Number(map.hour);
  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: hour === 24 ? 0 : hour,
    minute: Number(map.minute),
    dow: WEEKDAY_TO_NUM[map.weekday] ?? 0,
  };
}
