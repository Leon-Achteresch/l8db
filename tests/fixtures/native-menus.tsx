import { type ReactNode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { NewBadge } from "../../src/components/new-badge";
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuRadioGroup,
  ContextMenuRadioItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuSub,
  ContextMenuSubContent,
  ContextMenuSubTrigger,
  ContextMenuTrigger,
} from "../../src/components/ui/context-menu";
import { emitHotkeyAction, useHotkeyAction } from "../../src/lib/hotkeys";
import { WorkspacePaneContext } from "../../src/lib/workspace-pane";
import "../../src/index.css";

const log: string[] = [];
Object.assign(window, { __log: log, __emit: emitHotkeyAction });
const note = (text: string) => () => void log.push(text);

function Target({ name, children }: { name: string; children: ReactNode }) {
  return (
    <ContextMenu onOpenChange={(open) => log.push(`open:${open}`)}>
      <ContextMenuTrigger asChild>
        <button type="button" onPointerDown={note(`down:${name}`)}>
          {name}
        </button>
      </ContextMenuTrigger>
      <ContextMenuContent onCloseAutoFocus={note("focus")}>{children}</ContextMenuContent>
    </ContextMenu>
  );
}

function LateLabel() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const show = () => setReady(true);
    window.addEventListener("late", show);
    return () => window.removeEventListener("late", show);
  }, []);
  if (!ready) return null;
  return (
    <>
      <ContextMenuSeparator />
      <ContextMenuLabel>Erstellt: 01.02.2026</ContextMenuLabel>
    </>
  );
}

function Tabs() {
  const [hidden, setHidden] = useState(false);
  return (
    <Target name="tabs">
      <ContextMenuCheckboxItem
        checked={!hidden}
        onCheckedChange={(checked) => setHidden(!checked)}
        onSelect={(event) => event.preventDefault()}
      >
        Spalten
      </ContextMenuCheckboxItem>
    </Target>
  );
}

function Layout() {
  const [layout, setLayout] = useState("unten");
  return (
    <Target name="layout">
      <ContextMenuRadioGroup value={layout} onValueChange={setLayout}>
        <ContextMenuRadioItem value="unten">Unten</ContextMenuRadioItem>
        <ContextMenuRadioItem value="rechts">Rechts</ContextMenuRadioItem>
      </ContextMenuRadioGroup>
    </Target>
  );
}

function Rows() {
  const [row, setRow] = useState<string | null>(null);
  return (
    <table>
      <ContextMenu eager onOpenChange={(open) => !open && setRow(null)}>
        <ContextMenuTrigger asChild>
          <tbody
            onContextMenuCapture={(event) => {
              const row = (event.target as HTMLElement).closest("tr");
              if (row) setRow(row.textContent);
              else event.stopPropagation();
            }}
          >
            {["Zeile 1", "Zeile 2"].map((name) => (
              <tr key={name}>
                <td>{name}</td>
              </tr>
            ))}
          </tbody>
        </ContextMenuTrigger>
        {row && (
          <ContextMenuContent>
            <ContextMenuItem onSelect={note(`row:${row}`)}>{row} löschen</ContextMenuItem>
          </ContextMenuContent>
        )}
      </ContextMenu>
    </table>
  );
}

function Pane({ index }: { index: number }) {
  useHotkeyAction("query.run", note(`run:${index}`));
  return null;
}

function App() {
  return (
    <div className="flex flex-col items-start gap-2 p-4">
      <Target name="tabelle">
        <ContextMenuLabel>ORDERS</ContextMenuLabel>
        <ContextMenuItem onSelect={note("open")}>
          Öffnen<ContextMenuShortcut>↵</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuItem onSelect={note("new")}>
          In Bereich {2} öffnen
          <ContextMenuShortcut>⌘↵</ContextMenuShortcut>
        </ContextMenuItem>
        <ContextMenuSub>
          <ContextMenuSubTrigger>
            Kopieren als
            <NewBadge />
          </ContextMenuSubTrigger>
          <ContextMenuSubContent>
            <ContextMenuItem onSelect={note("name")}>
              <span>Name</span>
              <ContextMenuShortcut>⌘C</ContextMenuShortcut>
            </ContextMenuItem>
            <ContextMenuItem onSelect={note("full")}>
              <svg aria-hidden="true" />
              Vollständiger Name<ContextMenuShortcut>⌥⌘C</ContextMenuShortcut>
            </ContextMenuItem>
          </ContextMenuSubContent>
        </ContextMenuSub>
        <ContextMenuSeparator />
        <ContextMenuItem disabled onSelect={note("locked")}>
          Leeren…
        </ContextMenuItem>
        <ContextMenuItem variant="destructive" onSelect={note("drop")}>
          Löschen…<ContextMenuShortcut>⌘⌫</ContextMenuShortcut>
        </ContextMenuItem>
      </Target>
      <Tabs />
      <Layout />
      <Target name="suche">
        <ContextMenuItem>Öffnen</ContextMenuItem>
        <input aria-label="Filter" />
      </Target>
      <Target name="zeiten">
        <ContextMenuItem>Öffnen</ContextMenuItem>
        <LateLabel />
      </Target>
      <Target name="viele">
        {Array.from({ length: 200 }, (_, index) => (
          <ContextMenuItem key={String(index)} onSelect={note(`item:${index}`)}>
            Eintrag {index}
            <ContextMenuShortcut>⌘C</ContextMenuShortcut>
          </ContextMenuItem>
        ))}
      </Target>
      <Rows />
      {[0, 1].map((index) => (
        <WorkspacePaneContext key={index} value={{ index, focused: index === 1 }}>
          <Pane index={index} />
        </WorkspacePaneContext>
      ))}
    </div>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
