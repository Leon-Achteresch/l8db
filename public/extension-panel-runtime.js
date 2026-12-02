(() => {
  const scripts = JSON.parse(document.currentScript.dataset.scripts ?? "[]");
  const { eval: evaluateScript } = globalThis;
  for (const code of scripts) {
    try {
      evaluateScript(code);
    } catch (error) {
      console.error(error);
    }
  }
})();
