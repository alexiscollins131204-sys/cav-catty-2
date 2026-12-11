const { getConfig } = require('../config/env');

function resolveTimeZone(explicitTz) {
  if (explicitTz) return explicitTz;
  try {
    return getConfig({ requireDiscord: false, requireDb: false }).TIMEZONE;
  } catch {
    return process.env.TIMEZONE || 'Asia/Ho_Chi_Minh';
  }
}

function getDaysInMonth(year, month) {
  return new Date(year, month, 0).getDate();
}

function getNowParts(date = new Date(), timeZone = resolveTimeZone()) {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23'
  });

  const parts = {};
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') {
      parts[part.type] = part.value;
    }
  }

  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  const hour = Number(parts.hour);
  const minute = Number(parts.minute);
  const second = Number(parts.second);

  const monthStr = String(month).padStart(2, '0');
  const dayStr = String(day).padStart(2, '0');

  return {
    year,
    month,
    day,
    hour,
    minute,
    second,
    dateStr: `${year}-${monthStr}-${dayStr}`,
    monthKey: `${year}-${monthStr}`,
    lastDayOfMonth: getDaysInMonth(year, month)
  };
}

function getTodayVN(date = new Date()) {
  return getNowParts(date).dateStr;
}

function getCurrentMonthKeyVN(date = new Date()) {
  return getNowParts(date).monthKey;
}

function getNextMonthKey(monthKey) {
  const [yStr, mStr] = monthKey.split('-');
  let year = Number(yStr);
  let month = Number(mStr) + 1;
  if (month > 12) {
    month = 1;
    year += 1;
  }
  return `${year}-${String(month).padStart(2, '0')}`;
}

function getNextMonthNumber(month) {
  return month === 12 ? 1 : month + 1;
}

function getMonthNumberFromKey(monthKey) {
  return Number(monthKey.split('-')[1]);
}

function getTimeframeFilter(timeframe) {
  const parts = getNowParts();

  if (timeframe === 'today') {
    return { type: 'exact', value: parts.dateStr };
  }

  if (timeframe === 'week') {
    const dates = [];
    const nowMs = Date.now();
    for (let i = 0; i < 7; i++) {
      dates.push(getNowParts(new Date(nowMs - i * 86400000)).dateStr);
    }
    return { type: 'in', values: dates };
  }

  if (timeframe === 'month') {
    return { type: 'prefix', prefix: parts.monthKey };
  }

  if (timeframe === 'year') {
    return { type: 'prefix', prefix: String(parts.year) };
  }

  return { type: 'all' };
}

function formatDuration(seconds) {
  const safeSeconds = Math.max(0, Math.floor(seconds || 0));
  if (safeSeconds < 60) return `${safeSeconds}s`;
  const h = Math.floor(safeSeconds / 3600);
  const m = Math.floor((safeSeconds % 3600) / 60);
  const s = safeSeconds % 60;
  let result = '';
  if (h > 0) result += `${h}h `;
  if (m > 0) result += `${m}m `;
  if (s > 0) result += `${s}s`;
  return result.trim() || '0s';
}

module.exports = {
  getNowParts,
  getDaysInMonth,
  getTodayVN,
  getCurrentMonthKeyVN,
  getNextMonthKey,
  getNextMonthNumber,
  getMonthNumberFromKey,
  getTimeframeFilter,
  formatDuration
};
