(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ViewUrlState = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  const METRICS = ["requests", "errorRate", "p95Ms", "costUsd"];
  const SERVICE_VIEWS = ["cards", "table"];

  function asParams(searchParams) {
    if (searchParams instanceof URLSearchParams) return searchParams;
    const value = String(searchParams || "").replace(/^\?/, "");
    return new URLSearchParams(value);
  }

  function validDate(value) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return false;
    const date = new Date(value + "T00:00:00Z");
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
  }

  function parseViewState(searchParams, hash, meta) {
    const params = asParams(searchParams);
    const range = meta.dateRange || meta;
    const services = new Set(meta.services || []);
    const rejected = [];
    const state = {
      service: "all", from: range.from, to: range.to,
      metric: "errorRate", detail: null, section: null, view: "cards"
    };
    const reject = (key) => { if (!rejected.includes(key)) rejected.push(key); };

    if (params.has("service")) {
      const value = params.get("service");
      if (value === "all" || services.has(value)) state.service = value;
      else reject("service");
    }
    if (params.has("metric")) {
      const value = params.get("metric");
      if (METRICS.includes(value)) state.metric = value;
      else reject("metric");
    }
    if (params.has("view")) {
      const value = params.get("view");
      if (SERVICE_VIEWS.includes(value)) state.view = value;
      else reject("view");
    }
    if (params.has("detail")) {
      const value = params.get("detail");
      if (services.has(value)) state.detail = value;
      else reject("detail");
    }

    let from = state.from;
    let to = state.to;
    let invalidDate = false;
    for (const key of ["from", "to"]) {
      if (!params.has(key)) continue;
      const value = params.get(key);
      if (!validDate(value)) { reject(key); invalidDate = true; continue; }
      const clamped = value < range.from ? range.from : value > range.to ? range.to : value;
      if (clamped !== value) reject(key);
      if (key === "from") from = clamped;
      else to = clamped;
    }
    if (invalidDate || from > to) {
      reject("from"); reject("to");
      from = range.from; to = range.to;
    }
    state.from = from;
    state.to = to;

    const normalizedHash = String(hash || "").replace(/^#/, "");
    if (normalizedHash === "trends" || normalizedHash === "issues") state.section = normalizedHash;
    else if (normalizedHash) reject("hash");
    return { state, rejected };
  }

  function serializeViewState(state) {
    const params = new URLSearchParams();
    params.set("service", state.service || "all");
    params.set("from", state.from);
    params.set("to", state.to);
    params.set("metric", state.metric || "errorRate");
    params.set("view", state.view || "cards");
    if (state.detail) params.set("detail", state.detail);
    return "?" + params.toString();
  }

  function presetViewState(preset, state, meta) {
    const range = meta.dateRange || meta;
    const next = { ...state };
    if (preset === "full") {
      next.from = range.from;
      next.to = range.to;
    } else if (preset === "last7" || preset === "last14") {
      const days = preset === "last7" ? 7 : 14;
      const end = range.to;
      const start = new Date(end + "T00:00:00Z");
      start.setUTCDate(start.getUTCDate() - (days - 1));
      const formatted = start.toISOString().slice(0, 10);
      next.from = formatted < range.from ? range.from : formatted;
      next.to = end > range.to ? range.to : end;
    }
    return next;
  }

  function daysOld(dataDate, todayDate) {
    if (!validDate(dataDate) || !validDate(todayDate)) throw new RangeError("Expected valid YYYY-MM-DD dates.");
    const dataTime = Date.parse(dataDate + "T00:00:00Z");
    const todayTime = Date.parse(todayDate + "T00:00:00Z");
    return Math.floor((todayTime - dataTime) / 86400000);
  }

  function formatDateRange(from, to) {
    const format = (date, options) => new Date(date + "T00:00:00Z").toLocaleDateString("en-US", { ...options, timeZone: "UTC" });
    const fromYear = from.slice(0, 4);
    const toYear = to.slice(0, 4);
    if (fromYear === toYear) {
      return format(from, { month: "short", day: "numeric" }) + " – " + format(to, { month: "short", day: "numeric", year: "numeric" });
    }
    return format(from, { month: "short", day: "numeric", year: "numeric" }) + " – " + format(to, { month: "short", day: "numeric", year: "numeric" });
  }

  return { parseViewState, serializeViewState, presetViewState, daysOld, formatDateRange, METRICS };
});
