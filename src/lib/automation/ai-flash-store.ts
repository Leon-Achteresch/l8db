import { create } from "zustand";

const FLASH_MS = 2400;

interface AiFlashState {
  flashes: Record<string, number>;
  flash: (keys: string[]) => void;
}

let nonce = 0;

export const useAiFlashStore = create<AiFlashState>()((set) => ({
  flashes: {},
  flash: (keys) => {
    if (!keys.length) return;
    const id = ++nonce;
    set((state) => ({
      flashes: { ...state.flashes, ...Object.fromEntries(keys.map((key) => [key, id])) },
    }));
    setTimeout(() => {
      set((state) => {
        const flashes = { ...state.flashes };
        for (const key of keys) if (flashes[key] === id) delete flashes[key];
        return { flashes };
      });
    }, FLASH_MS);
  },
}));
