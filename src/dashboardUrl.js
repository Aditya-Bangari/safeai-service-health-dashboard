function resolveDashboardBaseUrl(env = process.env) {
  if (env.DASHBOARD_BASE_URL) return env.DASHBOARD_BASE_URL;
  if (env.VERCEL_PROJECT_PRODUCTION_URL) {
    const productionUrl = env.VERCEL_PROJECT_PRODUCTION_URL.trim();
    return /^https?:\/\//i.test(productionUrl) ? productionUrl : `https://${productionUrl}`;
  }
  return `http://127.0.0.1:${Number(env.PORT) || 3000}`;
}

module.exports = { resolveDashboardBaseUrl };
