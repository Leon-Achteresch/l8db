import { useEffect, useState } from "react";
import { TelemetryExampleList } from "@/features/usage-consent/telemetry-example-list";
import { type TelemetrySample, telemetryExample } from "@/lib/telemetry-example";

export function TelemetryExample() {
  const [samples, setSamples] = useState<TelemetrySample[] | null>(null);
  useEffect(() => {
    let active = true;
    void telemetryExample().then((next) => {
      if (active) setSamples(next);
    });
    return () => {
      active = false;
    };
  }, []);
  return <TelemetryExampleList samples={samples} />;
}
