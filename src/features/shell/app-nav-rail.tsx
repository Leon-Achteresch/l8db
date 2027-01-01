import { Link, useNavigate } from "@tanstack/react-router";
import { Plug, PlugZap } from "lucide";
import { MorphIcon } from "morphicons/react";
import { Fragment, useId } from "react";
import { SelectionHighlight } from "@/components/motion/selection-highlight";
import { Tooltip } from "@/components/motion/tooltip";
import { type AppSidebarNavItem, appSidebarData } from "@/features/sidebar/app-sidebar-data";
import { warmQueryEditor } from "@/lib/app-router";
import { useActiveConnection } from "@/lib/connections";
import { useActiveCapabilities } from "@/lib/db-selection";
import { isEasyModeRouteVisible } from "@/lib/easy-mode";
import { useRouterSelect } from "@/lib/hooks/use-router-select";
import { hasNewFeatures, useSeenNewFeatures } from "@/lib/new-features";
import { onLinkPress } from "@/lib/press";
import { useSettingsStore } from "@/lib/settings";
import { cn } from "@/lib/utils";

const connectItem: AppSidebarNavItem = {
  title: "Verbindungen",
  url: "/connections",
  feature: "connections",
  icon: Plug,
  activeIcon: PlugZap,
};

function isNavActive(url: string, pathname: string) {
  return url === "/" ? pathname === "/" : pathname.startsWith(url);
}

export function AppNavRail() {
  const navigate = useNavigate();
  const highlightId = useId();
  const caps = useActiveCapabilities();
  const easyMode = useSettingsStore((state) => state.easyMode);
  const seenFeatures = useSeenNewFeatures();
  const activeConnection = useActiveConnection();
  const navItems = (
    activeConnection
      ? appSidebarData.navMain.filter(
          (item) =>
            isEasyModeRouteVisible(item.url, easyMode) && (!item.available || item.available(caps)),
        )
      : [
          connectItem,
          ...appSidebarData.navMain.filter(
            (item) => item.connectionFree && isEasyModeRouteVisible(item.url, easyMode),
          ),
        ]
  ).sort((a, b) => (a.group ?? 0) - (b.group ?? 0));
  const activeUrl = useRouterSelect(
    (state) =>
      [...appSidebarData.navMain, connectItem].find((item) =>
        isNavActive(item.url, state.location.pathname),
      )?.url,
  );

  return (
    <nav
      data-startup=""
      data-tour="header-nav"
      aria-label="Bereiche"
      className="flex w-14 shrink-0 flex-col items-center gap-1.5 overflow-y-auto bg-sidebar py-2 [scrollbar-width:none]"
    >
      {navItems.map((item, index) => {
        const active = item.url === activeUrl;
        const groupStart = index > 0 && (navItems[index - 1].group ?? 0) !== (item.group ?? 0);
        return (
          <Fragment key={item.title}>
            {groupStart && <span aria-hidden="true" className="my-1 h-px w-6 shrink-0 bg-border" />}
            <Tooltip content={item.title} side="right">
              <Link
                to={item.url}
                tabIndex={0}
                {...onLinkPress(() => navigate({ to: item.url }))}
                preload={item.url === "/query" || item.url === "/compare" ? false : "intent"}
                onPointerEnter={item.url === "/query" ? warmQueryEditor : undefined}
                onFocus={item.url === "/query" ? warmQueryEditor : undefined}
                preloadDelay={80}
                aria-label={item.title}
                data-feature={item.feature}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "motion-nav-item relative isolate inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors",
                  "hover:bg-sidebar-accent hover:text-foreground",
                  active && "text-foreground",
                )}
              >
                {active && (
                  <SelectionHighlight
                    id={`nav-${highlightId}`}
                    className="pointer-events-none absolute inset-0 -z-10 rounded-[inherit] bg-sidebar-accent ring-1 ring-foreground/5"
                  />
                )}
                <MorphIcon
                  icon={active ? item.activeIcon : item.icon}
                  reducedMotion="user"
                  className="size-[18px]"
                  strokeWidth={2}
                />
                {hasNewFeatures(item.featureScope, seenFeatures) && (
                  <span
                    className="absolute right-1 top-1 size-1.5 rounded-full bg-primary"
                    role="img"
                    aria-label="Neu"
                  />
                )}
              </Link>
            </Tooltip>
          </Fragment>
        );
      })}
    </nav>
  );
}
