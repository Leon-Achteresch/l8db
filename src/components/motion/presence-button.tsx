import { PresenceContext, usePresence } from "motion/react";
import { type ComponentProps, useContext, useLayoutEffect, useState } from "react";
import { Button } from "@/components/ui/button";

type Props = ComponentProps<typeof Button> & { exit?: boolean };

export function PresenceButton({ exit = true, onAnimationEnd, ...props }: Props) {
  const [present, remove] = usePresence();
  const context = useContext(PresenceContext);
  const [arrives, setArrives] = useState(() => context !== null && context.initial !== false);
  useLayoutEffect(() => {
    if (present) return;
    if (!exit) return remove();
    const timer = setTimeout(remove, 240);
    return () => clearTimeout(timer);
  }, [present, exit, remove]);
  const state = present ? (arrives ? "enter" : undefined) : exit ? "exit" : undefined;
  return (
    <Button
      {...props}
      data-presence={state}
      onAnimationEnd={(event) => {
        onAnimationEnd?.(event);
        if (event.target !== event.currentTarget) return;
        if (present) setArrives(false);
        else remove();
      }}
    />
  );
}
