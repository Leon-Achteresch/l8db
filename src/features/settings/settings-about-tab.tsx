import { Link } from "@tanstack/react-router";
import { Check, Copy } from "lucide";
import { Bug, ExternalLink } from "lucide-react";
import { MorphIcon } from "morphicons/react";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { collectDiagnosticText } from "@/features/settings/bug-report-dialog";
import { OpenSourceLicensesDialog } from "@/features/settings/open-source-licenses-dialog";
import { ReportIssueDialog } from "@/features/settings/report-issue-dialog";
import { SettingsGroup } from "@/features/settings/settings-group";
import { SettingsRow } from "@/features/settings/settings-row";
import { UpdateSection } from "@/features/settings/update-section";
import { copyText } from "@/lib/clipboard";
import { websiteUrl } from "@/lib/website";
import { showCopiedMessage } from "@/lib/workspace-status";

const EXTERNAL_LINKS = [
  { label: "GitHub", href: "https://github.com/Leon-Achteresch/l8db" },
  { label: "Datenschutz", href: websiteUrl("/datenschutz") },
  { label: "Impressum", href: websiteUrl("/impressum") },
];

export function SettingsAboutTab() {
  const [copied, setCopied] = useState(false);
  const [reportOpen, setReportOpen] = useState(false);
  const [licensesOpen, setLicensesOpen] = useState(false);

  const copyDiagnosticInfo = async () => {
    const info = await collectDiagnosticText();

    try {
      await copyText(info);
      setCopied(true);
      showCopiedMessage("Diagnose-Informationen in die Zwischenablage kopiert");
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error("Kopieren fehlgeschlagen");
    }
  };

  return (
    <div className="@container space-y-6">
      <h2 className="text-base font-semibold tracking-tight">Über & Updates</h2>
      <UpdateSection />
      <SettingsGroup title="Hilfe">
        <SettingsRow settingId="bug-report" featureId="settings.about.report-issue">
          <Button variant="outline" size="sm" onClick={() => setReportOpen(true)}>
            <Bug className="size-3.5" />
            <span>Bug melden</span>
          </Button>
        </SettingsRow>
        <SettingsRow settingId="diagnostics">
          <Button variant="outline" size="sm" onClick={() => void copyDiagnosticInfo()}>
            <MorphIcon
              icon={copied ? Check : Copy}
              className={copied ? "size-3.5 text-emerald-500" : "size-3.5"}
            />
            <span>{copied ? "Kopiert" : "Infos kopieren"}</span>
          </Button>
        </SettingsRow>
      </SettingsGroup>
      <ReportIssueDialog open={reportOpen} onOpenChange={setReportOpen} />
      <SettingsGroup title="Mehr">
        <div className="-mx-2 flex flex-wrap gap-1 py-1">
          <Button variant="ghost" size="sm" asChild>
            <Link to="/about" data-setting-id="about">
              Über l8db
            </Link>
          </Button>
          <Button variant="ghost" size="sm" asChild>
            <Link to="/docs" data-setting-id="documentation">
              Dokumentation
            </Link>
          </Button>
          <Button variant="ghost" size="sm" asChild>
            <Link to="/release-notes" data-setting-id="release-notes">
              Release Notes
            </Link>
          </Button>
          <Button
            variant="ghost"
            size="sm"
            data-setting-id="open-source-licenses"
            onClick={() => setLicensesOpen(true)}
          >
            Lizenzen
          </Button>
          {EXTERNAL_LINKS.map((link) => (
            <Button key={link.label} variant="ghost" size="sm" asChild>
              <a href={link.href} target="_blank" rel="noreferrer">
                {link.label}
                <ExternalLink className="size-3 text-muted-foreground" />
              </a>
            </Button>
          ))}
        </div>
      </SettingsGroup>
      <OpenSourceLicensesDialog open={licensesOpen} onOpenChange={setLicensesOpen} />
    </div>
  );
}
