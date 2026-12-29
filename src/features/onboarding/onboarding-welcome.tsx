import { motion } from "motion/react";
import { AppLogo } from "@/components/app-logo";
import { ProviderLogo } from "@/components/provider-logo";
import { Button } from "@/components/ui/button";
import { EASE_OUT } from "@/lib/ease";

const DATABASES = [
  "postgres",
  "oracle",
  "mssql",
  "mysql",
  "mongodb",
  "redis",
  "sqlite",
  "duckdb",
  "clickhouse",
  "snowflake",
];

const GROUP = { shown: { transition: { staggerChildren: 0.08 } } };
const ITEM = {
  hidden: { opacity: 0, transform: "translateY(12px)" },
  shown: {
    opacity: 1,
    transform: "translateY(0px)",
    transition: { duration: 0.6, ease: EASE_OUT },
  },
};

interface Props {
  onStart: () => void;
  onSkip: () => void;
}

export function OnboardingWelcome({ onStart, onSkip }: Props) {
  return (
    <motion.div
      className="absolute inset-0 z-10 flex flex-col items-center justify-center px-6 text-center lg:justify-start lg:pt-[13vh]"
      variants={GROUP}
      initial="hidden"
      animate="shown"
      exit={{ opacity: 0, transition: { duration: 0.2 } }}
    >
      <motion.div variants={ITEM}>
        <AppLogo alt="" className="size-14" />
      </motion.div>
      <motion.h1
        variants={ITEM}
        className="mt-5 text-4xl font-semibold tracking-[-0.03em] text-balance sm:text-5xl"
      >
        Alle Datenbanken. Ein Client.
      </motion.h1>
      <motion.div variants={ITEM} className="mt-7 flex items-center gap-2">
        <Button autoFocus size="lg" className="px-6" onClick={onStart}>
          Einrichten
        </Button>
        <Button variant="ghost" size="lg" onClick={onSkip}>
          Überspringen
        </Button>
      </motion.div>
      <motion.div
        variants={ITEM}
        aria-hidden
        className="mt-8 flex flex-wrap justify-center gap-5 opacity-80"
      >
        {DATABASES.map((id) => (
          <ProviderLogo key={id} providerId={id} className="size-5" />
        ))}
      </motion.div>
    </motion.div>
  );
}
