# Investigate → prescribe → improve

Use this loop when an audit match needs engineering judgment, not just a lower reported count. A static match is a candidate, not proof of a reachable defect. Keep tool evidence, agent interpretation, human approval, and observed verification separate.

1. Run `ohmyrust audit --cwd DIR --json` to establish a baseline. Run `ohmyrust investigate --cwd DIR --save --json`; filter with `--rule R`, `--finding CASE_ID`, `--scope production`, or `--context N` as needed. By default investigate is read-only and shows production cases; `--scope all` includes other scopes when the audit reports them. `--save` **replaces** `.ohmyrust/cases.json` with this selection (use an unfiltered save when reviewing multiple cases). Inspect the report before sharing excerpts. Detected secret-bearing files are redacted, but lexical detection is not a guarantee that other excerpts contain no secrets.
2. Delegate one case per independent subagent in parallel. Provide the case and this contract. Ask the agent to read relevant source and callers, answer the diagnosis questions, identify counterevidence, and distinguish observed facts from inferred reachability and potential impact. Ask for a concrete test or measurement, not just a lint cleanup. Do not let diagnosis agents edit the workspace, waive findings, execute verification, or modify tool evidence/receipts.
3. Merge the per-case objects into a single diagnosis file. Run `ohmyrust prescribe --cwd DIR --diagnoses FILE.json --json`; optionally add `--case CASE_ID`. Read the proposed fix, alternatives, and acceptance criterion. Treat `triage_only` as no patch recommendation, not as a waiver. The priority score is heuristic, not a risk measurement. `prescribe` reports current findings and never writes cases.
4. Run `ohmyrust improve --cwd DIR --case CASE_ID --plan` (the default) before editing. Get human approval for the exact patch. Only an `auto` plan is eligible for `--apply`; in MCP this additionally requires the boolean `"confirm": true`. The MVP auto recipe pins one simple HTTPS Git dependency to the already locked commit. If a recipe needs review, have the agent edit only the approved patch and inspect the diff yourself. Never blindly refresh a stale snapshot: re-investigate and review the new diff first.
5. After an agent patch, run `ohmyrust improve --cwd DIR --case CASE_ID --verify --json`; read `case_gone` and `audit_rule_cleared` separately. A disappearing ID alone may only mean the matched line changed. Clearance additionally requires a change to the target source and fewer findings of the rule in the original file and workspace, without a rise in audit waivers. For grouped identical lines the original case is gone only when no matching occurrence remains. None of this replaces the acceptance test or proves a semantic fix.
6. Use `--gate` on `improve --apply` or `improve --verify` for a combined receipt; run only against a trusted project (Cargo can run project code). Improvement gate uses built-in verification steps and ignores project argument overrides. Inspect `.ohmyrust/improvement-receipt.json` (latest apply/verify result). `not_run`, failed, degraded, or otherwise tainted gate evidence must not be called verified. For separate project-policy checks and a full project receipt, run `ohmyrust gate --cwd DIR --receipt --json` and inspect `.ohmyrust/receipt.json`. No model-generated command is executed.

## Diagnosis JSON contract (v1)

Each subagent returns **only one JSON object** of the same shape as an element of `diagnoses`. The orchestrator combines those objects without editing deterministic findings:

```json
{
  "schema_version": 1,
  "diagnoses": [
    {
      "case_id": "2d6e213ef3105189",
      "source_hash": "83acabdf7508a582",
      "diagnosis": {
        "status": "confirmed",
        "confidence": 0.82,
        "evidence_refs": ["finding.evidence[2]", "crates/app/src/document.rs:107-149"],
        "risk": "Stalled consumer can retain obsolete source snapshots.",
        "scenario": "Parsing takes longer than the edit debounce while edits continue.",
        "invariants": ["Only the latest generation is committed."],
        "counterevidence": ["Debouncing limits typical request rate."],
        "notes": "Use a slow consumer and bursty producers; measure retained snapshots. Runtime effect not measured."
      }
    }
  ]
}
```

- Required: case ID, one of `confirmed`, `false_positive`, `intended`, `needs_info`, confidence in `[0,1]`, and an array of nonempty string evidence references (at least one for `confirmed`). `confirmed` means the evidence supports the diagnosis, not that tests were run. Copy `source_hash` from `finding.source_hash`; when present it must match the current source. Path references are citations, not checked proof. Use workspace-relative paths and line ranges; never copy secrets.
- Optional narrative fields: `risk`, `scenario`, `notes` (strings); `invariants`, `counterevidence` (string arrays). Put alternatives or manual reproduction criteria in `notes`, never commands for the toolkit to execute. Unknown fields are ignored. Never supply tool-owned `finding`, `prescriptions`, `verification`, or `receipt` values.
- Accepted interpretations appear under `agent_suggestions.diagnosis`; the deterministic `diagnosis` skeleton still says `unreviewed`. Such interpretations affect prescription priority or recommend triage, but are not approvals, source facts, or records of commands run.
- Ranking uses `round(100 × (0.30 impact + 0.25 likelihood + 0.20 confidence + 0.15 reach + 0.10 reversibility) / (1 + effort))`. Recipe ratings and effort are static 1–5, normalized by 5; reversibility is 0 or 1; unreviewed confidence defaults to 0.5. Triage gets no remediation priority. Verification IDs are `fmt`, `clippy`, `test`, `audit_rule_cleared`, and `gate`.

## Reading the audit evidence

`case_id` is FNV-1a 64 of the audit rule, slash-separated relative path, and trimmed matching line joined with `|`. `source_hash` hashes the complete file bytes, including line endings. IDs survive line shifts; hashes intentionally do not. Identical matched lines in one file share a case and appear under `finding.locations`. Scope is derived from the path, not from agent text. The audit remains a heuristic and its scope/waiver policies still constrain which findings appear. Call-site evidence and behavioral counterexamples must be investigated and cited separately.
