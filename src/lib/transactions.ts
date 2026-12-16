import { create } from "zustand";
import { persist } from "zustand/middleware";
import { createSafeJsonStorage } from "@/lib/buffered-storage";

import { listTransactions } from "@/lib/db/transactions";
import { mergeOwnChanges, syncAcrossWindows } from "@/lib/window-sync";

export interface TransactionChange {
  id: string;
  type: "update" | "query" | "insert" | "delete";
  timestamp: number;
  schema?: string;
  table?: string;
  ctid?: string;
  rowKey?: string;
  oldValues?: Record<string, unknown>;
  newValues?: Record<string, string | null>;
  rowValues?: Record<string, unknown>;
  sql?: string;
  rowsAffected?: number | null;
  fromSql?: boolean;
  planned?: boolean;
  detailsUnavailable?: boolean;
}

export interface DatabaseChanges {
  changes: TransactionChange[];
  notes: string[];
  at: number;
}

export interface ActiveTransaction {
  lastError?: string;
  databaseChanges?: DatabaseChanges;
  txId: string;
  connectionId: string;
  connectionName: string;
  database?: string;
  scope?: TransactionScope;
  changes: TransactionChange[];
  startedAt: number;
}

export type TransactionScope =
  | { type: "connection" }
  | { type: "query" }
  | { type: "table"; schema: string; table: string };

interface TransactionStoreState {
  transactions: ActiveTransaction[];
  busyTransactions: Record<string, number>;
  finalizingTransactions: string[];
  panelOpen: boolean;
  panelExpanded: boolean;
  panelDocked: boolean;
  togglePanel: () => void;
  setPanelOpen: (open: boolean) => void;
  setPanelExpanded: (expanded: boolean) => void;
  setPanelDocked: (docked: boolean) => void;
  addTransaction: (tx: ActiveTransaction) => void;
  removeTransaction: (txId: string) => void;
  addChange: (txId: string, change: TransactionChange) => void;
  clearChanges: (txId: string) => void;
  setDatabaseChanges: (txId: string, databaseChanges: DatabaseChanges) => void;
  syncWithBackend: () => Promise<void>;
}

let sharedTransactions: ActiveTransaction[] | undefined;
let flushedTransactions: ActiveTransaction[] = [];

function persistedTransactions(mine: ActiveTransaction[]): ActiveTransaction[] {
  const before = flushedTransactions;
  flushedTransactions = mine;
  if (!sharedTransactions) return mine;
  sharedTransactions = mergeOwnChanges(sharedTransactions, before, mine, (tx) => tx.txId);
  return sharedTransactions;
}

type PersistedTransactionState = {
  transactions: ActiveTransaction[];
  panelOpen: boolean;
  panelDocked: boolean;
};

function createTransactionStorage() {
  const base = createSafeJsonStorage<PersistedTransactionState>();
  if (!base) return undefined;
  let lastTransactions: ActiveTransaction[] | undefined;
  let lastPanelOpen: boolean | undefined;
  let lastPanelDocked: boolean | undefined;
  return {
    getItem: base.getItem.bind(base),
    removeItem: base.removeItem.bind(base),
    setItem: (name: string, value: { state: PersistedTransactionState; version?: number }) => {
      const next = value.state;
      if (
        next.transactions === lastTransactions &&
        next.panelOpen === lastPanelOpen &&
        next.panelDocked === lastPanelDocked
      ) {
        return;
      }
      lastTransactions = next.transactions;
      lastPanelOpen = next.panelOpen;
      lastPanelDocked = next.panelDocked;
      return base.setItem(name, value);
    },
  };
}

export const useTransactionStore = create<TransactionStoreState>()(
  persist(
    (set, get) => ({
      transactions: [],
      busyTransactions: {},
      finalizingTransactions: [],
      panelOpen: false,
      panelExpanded: false,
      panelDocked: false,

      togglePanel: () => set((s) => ({ panelOpen: !s.panelOpen })),
      setPanelOpen: (open) => set({ panelOpen: open }),
      setPanelExpanded: (expanded) => set({ panelExpanded: expanded }),
      setPanelDocked: (docked) => set({ panelDocked: docked }),

      addTransaction: (tx) => set((s) => ({ transactions: [...s.transactions, tx] })),

      removeTransaction: (txId) =>
        set((s) => ({
          transactions: s.transactions.filter((t) => t.txId !== txId),
        })),

      addChange: (txId, change) =>
        set((s) => ({
          transactions: s.transactions.map((t) =>
            t.txId === txId ? { ...t, changes: [...t.changes, change] } : t,
          ),
        })),

      clearChanges: (txId) =>
        set((s) => ({
          transactions: s.transactions.map((t) =>
            t.txId === txId ? { ...t, changes: [], databaseChanges: undefined } : t,
          ),
        })),

      setDatabaseChanges: (txId, databaseChanges) =>
        set((s) => ({
          transactions: s.transactions.map((t) =>
            t.txId === txId ? { ...t, databaseChanges } : t,
          ),
        })),

      syncWithBackend: async () => {
        try {
          const activeIds = await listTransactions();
          const current = get().transactions;
          const alive = current.filter((t) => activeIds.includes(t.txId));
          if (alive.length !== current.length) {
            set({ transactions: alive });
          }
        } catch {
          return;
        }
      },
    }),
    {
      name: "l8db.transactions",
      storage: createTransactionStorage(),
      partialize: (state) => ({
        transactions: persistedTransactions(state.transactions),
        panelOpen: state.panelOpen,
        panelDocked: state.panelDocked,
      }),
    },
  ),
);

flushedTransactions = useTransactionStore.getState().transactions;

syncAcrossWindows("l8db.transactions", (value) => {
  try {
    const transactions = JSON.parse(value ?? "null")?.state?.transactions;
    if (Array.isArray(transactions)) sharedTransactions = transactions;
  } catch {
    return;
  }
});

export function getTransactionForConnection(connectionId: string): ActiveTransaction | undefined {
  return useTransactionStore.getState().transactions.find((t) => t.connectionId === connectionId);
}

export function findTransaction(
  transactions: ActiveTransaction[],
  connectionId: string,
  database: string | null | undefined,
  scope: TransactionScope,
): ActiveTransaction | undefined {
  const candidates = transactions.filter(
    (tx) => tx.connectionId === connectionId && (tx.database ?? null) === (database ?? null),
  );
  return (
    candidates.find((tx) => {
      if (tx.scope?.type !== scope.type) return false;
      return (
        scope.type !== "table" ||
        (tx.scope.type === "table" &&
          tx.scope.schema === scope.schema &&
          tx.scope.table === scope.table)
      );
    }) ?? candidates.find((tx) => !tx.scope || tx.scope.type === "connection")
  );
}

export function getQueryTransaction(connectionId: string, database?: string | null) {
  return findTransaction(useTransactionStore.getState().transactions, connectionId, database, {
    type: "query",
  });
}

export function getTableTransaction(
  connectionId: string,
  database: string | null | undefined,
  schema: string,
  table: string,
) {
  return findTransaction(useTransactionStore.getState().transactions, connectionId, database, {
    type: "table",
    schema,
    table,
  });
}

export function tableReadTransactionId(
  transactions: ActiveTransaction[],
  connectionId: string,
  database: string | null | undefined,
  schema: string,
  table: string,
): string | undefined {
  return (
    findTransaction(transactions, connectionId, database, { type: "table", schema, table }) ??
    findTransaction(transactions, connectionId, database, { type: "query" })
  )?.txId;
}
