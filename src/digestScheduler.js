const WEEKDAYS = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

function parseCronField(value, min, max, allowSeven = false) {
  const numbers = new Set();
  for (const piece of value.split(",")) {
    const [rangePart, stepText] = piece.split("/");
    const step = stepText == null ? 1 : Number(stepText);
    if (!Number.isInteger(step) || step < 1) throw new Error(`Invalid cron field: ${value}`);
    let start; let end;
    if (rangePart === "*") { start = min; end = max; }
    else if (/^\d+$/.test(rangePart)) { start = Number(rangePart); end = stepText == null ? start : max; }
    else if (/^\d+-\d+$/.test(rangePart)) [start, end] = rangePart.split("-").map(Number);
    else throw new Error(`Invalid cron field: ${value}`);
    const allowedMax = allowSeven ? 7 : max;
    if (start < min || start > allowedMax || end < min || end > allowedMax || start > end) throw new Error(`Cron field out of range: ${value}`);
    for (let number = start; number <= end; number += step) numbers.add(allowSeven && number === 7 ? 0 : number);
  }
  return numbers;
}

function parseCronExpression(expression) {
  const fields = String(expression || "").trim().split(/\s+/);
  if (fields.length !== 5) throw new Error("DIGEST_SCHEDULE must have five cron fields: minute hour day-of-month month day-of-week.");
  return [
    parseCronField(fields[0], 0, 59), parseCronField(fields[1], 0, 23),
    parseCronField(fields[2], 1, 31), parseCronField(fields[3], 1, 12),
    parseCronField(fields[4], 0, 6, true)
  ];
}

function zonedParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23"
  }).formatToParts(date);
  return Object.fromEntries(parts.filter((part) => part.type !== "literal").map((part) => [part.type, part.value]));
}

function dateInTimeZone(date, timeZone) {
  const parts = zonedParts(date, timeZone);
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function cronMatches(date, expression, timeZone) {
  const fields = Array.isArray(expression) ? expression : parseCronExpression(expression);
  const parts = zonedParts(date, timeZone);
  const values = [Number(parts.minute), Number(parts.hour), Number(parts.day), Number(parts.month), WEEKDAYS[parts.weekday]];
  return values.every((value, index) => fields[index].has(value));
}

function localDateTimeCandidates(day, hour, minute, timeZone) {
  const [year, month, date] = day.split("-").map(Number);
  const wallTime = Date.UTC(year, month - 1, date, hour, minute);
  const candidates = new Map();
  for (const sampleOffset of [-12, 12]) {
    const sample = new Date(wallTime + sampleOffset * 60 * 60 * 1000);
    const parts = zonedParts(sample, timeZone);
    const represented = Date.UTC(Number(parts.year), Number(parts.month) - 1, Number(parts.day), Number(parts.hour), Number(parts.minute));
    const offset = represented - sample.getTime();
    const candidate = new Date(wallTime - offset);
    const check = zonedParts(candidate, timeZone);
    if (Number(check.year) === year && Number(check.month) === month && Number(check.day) === date &&
        Number(check.hour) === hour && Number(check.minute) === minute) {
      candidates.set(candidate.getTime(), candidate);
    }
  }
  return [...candidates.values()].sort((a, b) => a - b);
}

function nextCronRun(after, expression, timeZone) {
  const fields = Array.isArray(expression) ? expression : parseCronExpression(expression);
  zonedParts(new Date(after), timeZone);
  const initialDay = dateInTimeZone(new Date(after), timeZone);
  const [initialYear, initialMonth, initialDate] = initialDay.split("-").map(Number);
  const dayCursor = new Date(Date.UTC(initialYear, initialMonth - 1, initialDate));
  const hours = [...fields[1]].sort((a, b) => a - b);
  const minutes = [...fields[0]].sort((a, b) => a - b);
  for (let dayOffset = 0; dayOffset < 366 * 8; dayOffset += 1) {
    const day = dayCursor.toISOString().slice(0, 10);
    const [, monthText, dateText] = day.split("-");
    const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
    if (!fields[2].has(Number(dateText)) || !fields[3].has(Number(monthText)) || !fields[4].has(weekday)) {
      dayCursor.setUTCDate(dayCursor.getUTCDate() + 1);
      continue;
    }
    for (const hour of hours) {
      for (const minute of minutes) {
        for (const candidate of localDateTimeCandidates(day, hour, minute, timeZone)) {
          if (candidate > after && cronMatches(candidate, fields, timeZone)) return candidate;
        }
      }
    }
    dayCursor.setUTCDate(dayCursor.getUTCDate() + 1);
  }
  throw new Error("No matching digest run found within eight years.");
}

function formatScheduledRun(date, timeZone) {
  return new Intl.DateTimeFormat("en-US", {
    weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZoneName: "short", timeZone
  }).format(date);
}

function isDigestSchedulerEnabled(env = process.env) {
  return !env.VERCEL && Boolean(env.DIGEST_SCHEDULE);
}

function startDigestScheduler({ cronExpression, timeZone, run, onError = (error) => console.error("Digest scheduler failed:", error.message), intervalMs = 15000 }) {
  const parsed = parseCronExpression(cronExpression);
  zonedParts(new Date(), timeZone); // Validate the time-zone identifier before scheduling.
  let lastMinute = null;
  let running = false;
  const timer = setInterval(async () => {
    const now = new Date();
    const parts = zonedParts(now, timeZone);
    const minuteKey = `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
    if (running || minuteKey === lastMinute || !cronMatches(now, parsed, timeZone)) return;
    lastMinute = minuteKey;
    running = true;
    try { await run(dateInTimeZone(now, timeZone)); }
    catch (error) { onError(error); }
    finally { running = false; }
  }, intervalMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

module.exports = { parseCronExpression, cronMatches, dateInTimeZone, nextCronRun, formatScheduledRun, isDigestSchedulerEnabled, startDigestScheduler };
