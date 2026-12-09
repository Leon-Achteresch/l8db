export const DELIMITER_OPTIONS = [
  { value: ",", label: "Komma (,)" },
  { value: ";", label: "Semikolon (;)" },
  { value: "\t", label: "Tabulator" },
  { value: "|", label: "Pipe (|)" },
];

export const QUOTE_OPTIONS = [
  { value: '"', label: 'Doppeltes Anführungszeichen (")' },
  { value: "'", label: "Einfaches Anführungszeichen (')" },
];

export const DECIMAL_SEPARATOR_OPTIONS = [
  { value: "auto", label: "Auto" },
  { value: "comma", label: "1.234,5" },
  { value: "dot", label: "1,234.5" },
] as const;
