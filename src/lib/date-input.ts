import { format, isValid, parse } from "date-fns";

export type DateInputType = "date" | "datetime-local" | "time";

export const DATE_INPUT_FORMATS: Record<
  DateInputType,
  { value: string; length: number; display: string; placeholder: string; input: string[] }
> = {
  date: {
    value: "yyyy-MM-dd",
    length: 10,
    display: "dd.MM.yyyy",
    placeholder: "TT.MM.JJJJ",
    input: ["dd.MM.yyyy", "d.M.yyyy", "yyyy-MM-dd"],
  },
  "datetime-local": {
    value: "yyyy-MM-dd'T'HH:mm",
    length: 16,
    display: "dd.MM.yyyy HH:mm",
    placeholder: "TT.MM.JJJJ HH:MM",
    input: ["dd.MM.yyyy HH:mm", "d.M.yyyy H:mm", "yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd HH:mm"],
  },
  time: {
    value: "HH:mm",
    length: 5,
    display: "HH:mm",
    placeholder: "HH:MM",
    input: ["HH:mm", "H:mm"],
  },
};

const BASE = new Date(2000, 0, 1);

const read = (text: string, pattern: string) => {
  const date = parse(text, pattern, BASE);
  return isValid(date) && format(date, pattern) === text ? date : undefined;
};

export const readDateInput = (value: string, type: DateInputType) =>
  read(value.slice(0, DATE_INPUT_FORMATS[type].length), DATE_INPUT_FORMATS[type].value);

export function parseDateInputText(text: string, type: DateInputType): string | null {
  const trimmed = text.trim();
  if (!trimmed) return "";
  const formats = DATE_INPUT_FORMATS[type];
  const parsed = formats.input.map((pattern) => read(trimmed, pattern)).find(Boolean);
  return parsed ? format(parsed, formats.value) : null;
}
