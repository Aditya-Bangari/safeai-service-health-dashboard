(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.ViewDashboardMetrics = api;
})(typeof globalThis === "object" ? globalThis : this, function () {
  function countServiceDays(summaries, selectedService = "all") {
    return summaries
      .filter((summary) => selectedService === "all" || summary.service === selectedService)
      .reduce((total, summary) => total + (summary.days || 0), 0);
  }

  return { countServiceDays };
});
