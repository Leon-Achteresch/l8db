import { create } from "zustand";
import { persist, type StorageValue } from "zustand/middleware";
import { createBufferedJsonStorage, reportStorageFailure } from "@/lib/buffered-storage";
import { ownKeys } from "@/lib/window-sync";

export interface ObjectDraft {
  key: string;
  connectionId: string;
  database: string | null;
  title: string;
  objectKey: string;
  sql: string;
  base: string;
  updatedAt: number;
}

interface DraftsState {
  drafts: Record<string, ObjectDraft>;
  put: (draft: Omit<ObjectDraft, "updatedAt">) => void;
  remove: (key: string) => void;
}

export const OBJECT_DRAFTS_WRITE_DELAY_MS = 400;

const own = ownKeys<DraftsState>(["drafts"]);

const draftsStorage = createBufferedJsonStorage<Pick<DraftsState, "drafts">>(
  () => window.localStorage,
  OBJECT_DRAFTS_WRITE_DELAY_MS,
  (value): StorageValue<Pick<DraftsState, "drafts">> => {
    own.settle();
    return { ...value, state: { drafts: useObjectDrafts.getState().drafts } };
  },
);

export function flushObjectDrafts() {
  try {
    draftsStorage.flush();
  } catch (error) {
    reportStorageFailure("l8db.object-drafts", error);
  }
}

export function objectDraftKey(connectionId: string, database: string | null, objectKey: string) {
  return JSON.stringify([connectionId, database, objectKey]);
}

export const useObjectDrafts = create<DraftsState>()(
  persist(
    (set) => ({
      drafts: {},
      put: (draft) =>
        set((state) => ({
          drafts: { ...state.drafts, [draft.key]: { ...draft, updatedAt: Date.now() } },
        })),
      remove: (key) => {
        set((state) => {
          const drafts = { ...state.drafts };
          delete drafts[key];
          return { drafts };
        });
        flushObjectDrafts();
      },
    }),
    {
      name: "l8db.object-drafts",
      storage: draftsStorage,
      partialize: (state) => ({ drafts: state.drafts }),
      merge: own.merge,
    },
  ),
);

own.sync("l8db.object-drafts", useObjectDrafts);
