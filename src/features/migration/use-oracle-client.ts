import { open } from "@tauri-apps/plugin-dialog";
import { useEffect, useState } from "react";
import { installDriver, oracleClientDownloadBytes, setOracleClientDir } from "@/lib/db";
import { loadProviders, useProvidersStore } from "@/lib/providers";

export interface OracleClient {
  ready: boolean;
  loading: boolean;
  megabytes: number;
  error: string | null;
  automatic: boolean;
  load: () => Promise<void>;
  choose: () => Promise<void>;
}

export function oracleClientReady(): boolean {
  const { loaded, providers } = useProvidersStore.getState();
  const status = providers.find((provider) => provider.kind === "oracle")?.driver_status;
  return !loaded || status?.available !== false;
}

export function useOracleClient(): OracleClient {
  const status = useProvidersStore(
    (state) => state.providers.find((provider) => provider.kind === "oracle")?.driver_status,
  );
  const known = useProvidersStore((state) => state.loaded);
  const [loading, setLoading] = useState(false);
  const [megabytes, setMegabytes] = useState(0);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!loading) return;
    const timer = setInterval(() => {
      void oracleClientDownloadBytes()
        .then((bytes) => bytes && setMegabytes(Math.round(bytes / 1_048_576)))
        .catch(() => undefined);
    }, 500);
    return () => clearInterval(timer);
  }, [loading]);

  const load = async () => {
    setLoading(true);
    setMegabytes(0);
    setError(null);
    try {
      await installDriver("oracle", "oracle");
      await loadProviders();
    } catch (caught) {
      setError(String(caught));
    } finally {
      setLoading(false);
    }
  };

  const choose = async () => {
    const dir = await open({ directory: true, multiple: false });
    if (typeof dir !== "string") return;
    try {
      await setOracleClientDir(dir);
      setError(null);
      await loadProviders();
    } catch (caught) {
      setError(String(caught));
    }
  };

  return {
    ready: !known || status?.available !== false,
    loading,
    megabytes,
    error,
    automatic: Boolean(status?.install_command),
    load,
    choose,
  };
}
