const windowParams = new URLSearchParams(
  typeof window === "undefined" ? "" : (window.location?.search ?? ""),
);

function remembered(name: string): string | null {
  const value = windowParams.get(name);
  try {
    const key = `l8db.window.${name}`;
    if (value !== null) sessionStorage.setItem(key, value);
    return value ?? sessionStorage.getItem(key);
  } catch {
    return value;
  }
}

export const popoutTabKey: string | null = remembered("popout");

export const windowConnectionId: string | null =
  popoutTabKey === null ? windowParams.get("connection") : remembered("connection");

export const isMainWindow =
  windowConnectionId === null && !windowParams.has("window") && popoutTabKey === null;
