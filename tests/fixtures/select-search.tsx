import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  CenterMorphModal,
  CenterMorphModalContent,
  CenterMorphModalTrigger,
} from "../../src/components/motion/center-morph-modal";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../src/components/ui/select";
import "../../src/index.css";

const params = new URLSearchParams(location.search);
const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => {
    if (i === 60) return `ITEM_60_${"W".repeat(44)}`;
    return i >= 90 && i < 98 ? `ITEM_${i}_${"i".repeat(60)}` : `ITEM_${i}`;
  });
const count = Number(params.get("count") ?? 0);
const initialItems = count
  ? numbered(count)
  : ["SHOP_TEST", "GLOBEX", "GLOBEX_TEST", ...Array.from({ length: 12 }, (_, i) => `DB_${i}`)];
const selected = params.get("value") ?? (params.has("selected") ? initialItems[0] : undefined);

function App() {
  const [items, setItems] = useState(initialItems);
  useEffect(() => {
    const grow = () => setItems(numbered(3000));
    window.addEventListener("grow", grow);
    return () => window.removeEventListener("grow", grow);
  }, []);
  const options = (params.has("plain") ? items.slice(0, 2) : items).map((item) => (
    <SelectItem key={item} value={item} disabled={item === "ITEM_2"}>
      {item}
    </SelectItem>
  ));
  return (
    <CenterMorphModal>
      <CenterMorphModalTrigger>
        <button type="button">Vergleich einrichten</button>
      </CenterMorphModalTrigger>
      <CenterMorphModalContent ariaLabel="Vergleich einrichten" className="max-w-xl">
        <div className="grid grid-cols-2 gap-3 p-5 pt-12">
          <div>Quelle</div>
          <Select defaultValue={selected}>
            <SelectTrigger className="w-full" aria-label="Zielverbindung">
              <SelectValue placeholder="Verbindung wählen" />
            </SelectTrigger>
            <SelectContent
              searchable={params.has("auto") || params.has("plain") ? undefined : true}
            >
              {params.has("grouped") ? <SelectGroup>{options}</SelectGroup> : options}
            </SelectContent>
          </Select>
        </div>
      </CenterMorphModalContent>
    </CenterMorphModal>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
