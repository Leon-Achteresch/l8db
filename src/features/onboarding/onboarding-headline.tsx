import { cn } from "@/lib/utils";

const SENTENCES = [
  { name: "all", text: "Alle Datenbanken.", className: "opacity-55" },
  { name: "one", text: "Ein Client.", className: "" },
].map((sentence) => ({
  ...sentence,
  letters: Array.from(sentence.text, (letter, index) => ({ letter, key: index })),
}));

export function OnboardingHeadline() {
  return (
    <h1
      data-intro="headline"
      aria-label={SENTENCES.map(({ text }) => text).join(" ")}
      className="flex flex-wrap justify-center gap-x-[0.24em] text-4xl leading-[1.12] font-semibold tracking-[-0.03em] sm:text-5xl lg:text-6xl [clip-path:inset(-3em_-3em_0_-3em)]"
    >
      {SENTENCES.map(({ name, letters, className }) => (
        <span
          key={name}
          aria-hidden
          data-intro={`sentence-${name}`}
          className={cn("whitespace-pre", className)}
        >
          {letters.map(({ letter, key }) => (
            <span key={key} data-intro={`letter-${name}`} className="inline-block">
              {letter}
            </span>
          ))}
        </span>
      ))}
    </h1>
  );
}
