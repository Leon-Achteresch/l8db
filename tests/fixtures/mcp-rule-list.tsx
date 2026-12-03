import { useState } from "react";
import { createRoot } from "react-dom/client";
import { McpRuleList } from "../../src/features/mcp/mcp-rule-list";
import type { RedactRule } from "../../src/lib/mcp";
import "../../src/index.css";

function Fixture() {
  const [rules, setRules] = useState<RedactRule[]>([
    { name: "E-Mail", pattern: "@", enabled: true },
  ]);
  return (
    <>
      <McpRuleList title="Spaltennamen" rules={rules} onChange={setRules} />
      <button type="button" onClick={() => setRules([])}>
        Leeren
      </button>
    </>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Fixture />);
