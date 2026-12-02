(() => {
  for (const name of Object.getOwnPropertyNames(globalThis)) {
    if (/^(?:webkit|moz)?RTC/.test(name)) {
      Object.defineProperty(globalThis, name, {
        value: undefined,
        writable: false,
        configurable: false,
      });
    }
  }
  const payload = document.currentScript.dataset.scripts;
  if (!payload) return;
  const scripts = JSON.parse(payload);
  const { eval: evaluateScript } = globalThis;
  for (const code of scripts) {
    try {
      evaluateScript(code);
    } catch (error) {
      console.error(error);
    }
  }
})();
