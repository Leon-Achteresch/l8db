(() => {
  let started = false;
  addEventListener("message", (event) => {
    if (started || event.source !== parent) return;
    const data = event.data;
    if (!data || data.source !== "l8db-panel-scripts" || !Array.isArray(data.scripts)) return;
    started = true;
    for (const code of data.scripts) {
      try {
        new Function(String(code))();
      } catch (error) {
        console.error(error);
      }
    }
  });
  parent.postMessage({ source: "l8db-panel-ready" }, "*");
})();
