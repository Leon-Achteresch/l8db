export function swallowHeldKey(): void {
  const swallow = (event: KeyboardEvent) => {
    if (event.repeat) event.preventDefault();
  };
  window.addEventListener("keydown", swallow, true);
  window.addEventListener("keyup", () => window.removeEventListener("keydown", swallow, true), {
    capture: true,
    once: true,
  });
}
