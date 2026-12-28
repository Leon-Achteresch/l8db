import { format, set } from "date-fns";
import { CalendarIcon } from "lucide-react";
import { type ComponentProps, useState } from "react";
import { de } from "react-day-picker/locale";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  DATE_INPUT_FORMATS,
  type DateInputType,
  parseDateInputText,
  readDateInput,
} from "@/lib/date-input";
import { cn } from "@/lib/utils";

type DateInputProps = Omit<
  ComponentProps<"input">,
  "type" | "value" | "defaultValue" | "onChange"
> & {
  type?: DateInputType;
  value: string;
  onValueChange: (value: string) => void;
};

export function DateInput({
  type = "date",
  value,
  onValueChange,
  className,
  placeholder,
  onBlur,
  ...props
}: DateInputProps) {
  const formats = DATE_INPUT_FORMATS[type];
  const [draft, setDraft] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState(false);
  const date = readDateInput(value, type);
  const edit = (text: string) => {
    setDraft(text);
    const next = parseDateInputText(text, type);
    if (next !== null) onValueChange(next);
  };
  const pick = (day: Date) => {
    const next =
      type === "date"
        ? day
        : set(day, { hours: date?.getHours() ?? 0, minutes: date?.getMinutes() ?? 0 });
    onValueChange(format(next, formats.value));
    setDraft(null);
    setOpen(false);
  };

  return (
    <div
      className={cn(
        "flex h-[calc(2.25rem+var(--ui-density-step))] w-full min-w-0 items-center rounded-lg border border-input bg-background/80 text-sm shadow-[inset_0_1px_0_oklch(1_0_0/0.35)] transition-[box-shadow,border-color] duration-200 focus-within:border-primary focus-within:ring-3 focus-within:ring-inset focus-within:ring-ring/40 has-[[aria-invalid=true]]:border-destructive has-[[aria-invalid=true]]:ring-3 has-[[aria-invalid=true]]:ring-destructive/20 dark:bg-input/30",
        className,
      )}
    >
      <input
        {...props}
        type="text"
        value={draft ?? (date ? format(date, formats.display) : value)}
        placeholder={placeholder ?? formats.placeholder}
        onChange={(event) => edit(event.target.value)}
        onBlur={(event) => {
          setDraft(null);
          onBlur?.(event);
        }}
        className="h-full min-w-0 flex-1 bg-transparent px-3 tabular-nums outline-none placeholder:text-muted-foreground disabled:opacity-50"
      />
      {type !== "time" && (
        <Popover
          open={open}
          onOpenChange={(next) => {
            setOpen(next);
            if (next) setOpened(true);
          }}
        >
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label="Datum wählen"
              title="Datum wählen"
              disabled={props.disabled}
              className="mr-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring disabled:cursor-not-allowed disabled:opacity-40 data-[state=open]:bg-muted data-[state=open]:text-foreground"
            >
              <CalendarIcon className="size-3.5" />
            </button>
          </PopoverTrigger>
          {opened && (
            <PopoverContent align="end" className="w-auto p-0">
              <Calendar
                mode="single"
                required
                locale={de}
                captionLayout="dropdown"
                endMonth={new Date(new Date().getFullYear() + 10, 11)}
                selected={date}
                defaultMonth={date}
                onSelect={pick}
              />
            </PopoverContent>
          )}
        </Popover>
      )}
    </div>
  );
}
