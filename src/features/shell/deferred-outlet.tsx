import { Outlet, useChildMatches } from "@tanstack/react-router";
import { Fragment, type ReactNode, startTransition, useEffect, useState } from "react";
import { afterPaint } from "@/lib/after-paint";

let painted = false;

export function DeferredOutlet({
  children = (outlet) => outlet,
}: {
  children?: (outlet: ReactNode) => ReactNode;
}) {
  const key = useChildMatches({ select: (matches) => matches[0]?.id ?? "" });
  const [mounted, setMounted] = useState(!painted);

  useEffect(() => {
    if (!painted)
      afterPaint(() => {
        painted = true;
      });
  }, []);

  useEffect(() => {
    if (mounted) return;
    let active = true;
    afterPaint(() => {
      if (active) startTransition(() => setMounted(true));
    });
    return () => {
      active = false;
    };
  }, [mounted]);

  return mounted
    ? children(
        <Fragment key={key}>
          <Outlet />
        </Fragment>,
      )
    : null;
}
