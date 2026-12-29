import { motion } from "motion/react";
import { AppLogo } from "@/components/app-logo";
import { ProviderLogo } from "@/components/provider-logo";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { DATABASES, rankOf, sideOf } from "./intro/databases";
import { IntroBackdrop } from "./intro/intro-backdrop";
import { IntroHero } from "./intro/intro-hero";
import type { Stage } from "./intro/score";
import { OnboardingHeadline } from "./onboarding-headline";

const FADE = ["", "opacity-90", "opacity-75", "opacity-60", "opacity-40"];
const ROW = DATABASES.map((database, index) => ({
  ...database,
  side: sideOf(index),
  rank: rankOf(index),
}));

interface Props {
  stage: Stage | null;
  onStart: () => void;
  onSkip: () => void;
}

export function OnboardingWelcome({ stage, onStart, onSkip }: Props) {
  return (
    <motion.div
      className="absolute inset-0 z-10"
      initial={stage ? false : { opacity: 0 }}
      animate={{ opacity: 1, transition: { duration: 0.4 } }}
      exit={{ opacity: 0, transition: { duration: 0.2 } }}
    >
      {stage && <IntroBackdrop stage={stage} />}
      <div className="absolute inset-0 flex flex-col items-center justify-center px-6 lg:justify-start lg:pt-[round(13vh,1px)]">
        <div aria-hidden className="grid grid-cols-[1fr_auto_1fr] items-center gap-6">
          {[-1, 1].map((side) => (
            <div
              key={side}
              className={cn("flex items-center gap-6", side < 0 ? "flex-row-reverse" : "order-1")}
            >
              {ROW.filter((database) => database.side === side).map(({ id, className, rank }) => (
                <span key={id} data-intro={`badge-${id}`} className={cn("flex", FADE[rank])}>
                  <ProviderLogo providerId={id} className={className} />
                </span>
              ))}
            </div>
          ))}
          <span data-intro="logo" className="flex">
            <AppLogo alt="" className="size-14" />
          </span>
        </div>
        <div className="mt-6">
          <OnboardingHeadline />
        </div>
        <div className="mt-8 flex items-center gap-2">
          <div data-intro="action">
            <Button autoFocus size="lg" className="px-6" onClick={onStart}>
              Einrichten
            </Button>
          </div>
          <div data-intro="action">
            <Button variant="ghost" size="lg" onClick={onSkip}>
              Überspringen
            </Button>
          </div>
        </div>
      </div>
      {stage && <IntroHero stage={stage} />}
    </motion.div>
  );
}
