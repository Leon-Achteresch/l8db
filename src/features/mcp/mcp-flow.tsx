import { Plus, Terminal } from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { type CSSProperties, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { AppLogo } from "@/components/app-logo";
import { ProviderLogo, ThesvgIcon } from "@/components/provider-logo";
import { mcpClientSvg } from "@/features/mcp/mcp-client-icons";
import type { McpTab } from "@/features/mcp/mcp-tabs";
import { providerFor } from "@/lib/connection-url";
import type { McpClient, McpConnection } from "@/lib/mcp";
import { cn } from "@/lib/utils";

interface McpFlowProps {
  enabled: boolean;
  clients: McpClient[];
  connections: McpConnection[];
  busy: ReadonlySet<string>;
  burst: number;
  onSelect: (tab: McpTab) => void;
}

type Side = "clients" | "connections";

interface FlowNode {
  key: string;
  side: Side;
  live: boolean;
  x: number;
  y: number;
}

interface FlowGeometry {
  width: number;
  height: number;
  hubX: number;
  hubY: number;
  hubRadius: number;
  nodes: FlowNode[];
}

interface FlowItem {
  key: string;
  icon: ReactNode;
  label: string;
}

const VISIBLE = 4;
const CYCLE = 3.4;
const TRAVEL = 0.7;
const STAGGER = 0.32;
const EASE = [0.22, 1, 0.36, 1] as const;
const SURGE_HIT = 0.55;

const hit = (name: string, burst: number, duration: number, delay = 0): CSSProperties => ({
  animation: `${name}-${burst % 2 ? "a" : "b"} ${duration}s cubic-bezier(0.3, 0, 0.2, 1) ${delay}s both`,
});

export function McpFlow({ enabled, clients, connections, busy, burst, onSelect }: McpFlowProps) {
  const reduce = useReducedMotion();
  const rootRef = useRef<HTMLDivElement>(null);
  const hubRef = useRef<HTMLDivElement>(null);
  const [geometry, setGeometry] = useState<FlowGeometry | null>(null);
  const [hovered, setHovered] = useState<Side | null>(null);

  const registered = clients.filter((client) => client.registered);
  const exposed = connections.filter((connection) => connection.exposed);
  const signature = [
    enabled ? "on" : "off",
    ...registered.slice(0, VISIBLE).map((client) => client.id),
    "|",
    ...exposed.slice(0, VISIBLE).map((connection) => connection.id),
  ].join(",");

  useLayoutEffect(() => {
    const root = rootRef.current;
    const hub = hubRef.current;
    if (!root || !hub || !signature) return;
    const place = (element: HTMLElement) => {
      let x = 0;
      let y = 0;
      let node: HTMLElement | null = element;
      while (node && node !== root) {
        x += node.offsetLeft;
        y += node.offsetTop;
        node = node.offsetParent as HTMLElement | null;
      }
      return { x, y, width: element.offsetWidth, height: element.offsetHeight };
    };
    const measure = () => {
      const hubBox = place(hub);
      const next: FlowGeometry = {
        width: root.offsetWidth,
        height: root.offsetHeight,
        hubX: hubBox.x + hubBox.width / 2,
        hubY: hubBox.y + hubBox.height / 2,
        hubRadius: hubBox.width / 2,
        nodes: Array.from(root.querySelectorAll<HTMLElement>("[data-flow-side]")).map((element) => {
          const box = place(element);
          const side = element.dataset.flowSide as Side;
          return {
            key: element.dataset.flowKey ?? "",
            side,
            live: element.dataset.flowLive === "true",
            x: side === "clients" ? box.x + box.width : box.x,
            y: box.y + box.height / 2,
          };
        }),
      };
      setGeometry((previous) =>
        JSON.stringify(previous) === JSON.stringify(next) ? previous : next,
      );
    };
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    for (const column of root.querySelectorAll("[data-flow-column]")) observer.observe(column);
    measure();
    return () => observer.disconnect();
  }, [signature]);

  const busyIds = new Set(
    exposed.filter((connection) => busy.has(connection.name)).map((connection) => connection.id),
  );
  const running = (node: { side: Side; key: string }) =>
    node.side === "clients" ? busyIds.size > 0 : busyIds.has(node.key);
  const impact = busyIds.size > 0 && !reduce;

  const live = (side: Side) =>
    enabled && (side === "clients" ? registered.length : exposed.length) > 0;

  const column = (side: Side, title: string, items: FlowItem[], empty: string) => (
    <button
      type="button"
      data-flow-column
      onClick={() => onSelect(side)}
      onPointerEnter={() => setHovered(side)}
      onPointerLeave={() => setHovered(null)}
      onFocus={() => setHovered(side)}
      onBlur={() => setHovered(null)}
      className={cn(
        "group flex min-w-0 cursor-pointer flex-col gap-1.5 justify-self-stretch rounded-2xl p-3 outline-none transition-colors hover:bg-background/50 focus-visible:ring-2 focus-visible:ring-ring active:bg-background/70",
        side === "clients" ? "items-end text-right" : "items-start text-left",
      )}
    >
      <span className="px-1 pb-0.5 font-mono text-[10px] tracking-widest text-muted-foreground uppercase">
        {title}
      </span>
      {items.length ? (
        <>
          {items.slice(0, VISIBLE).map((item, index) => (
            <motion.span
              key={item.key}
              data-flow-side={side}
              data-flow-key={item.key}
              data-flow-live={live(side)}
              initial={reduce ? false : { opacity: 0, x: side === "clients" ? -12 : 12 }}
              animate={{ opacity: 1, x: 0 }}
              transition={{ duration: 0.5, ease: EASE, delay: 0.05 + index * 0.06 }}
              style={
                impact && running({ side, key: item.key })
                  ? side === "clients"
                    ? hit("mcp-knock-left", burst, 0.45)
                    : hit("mcp-knock-right", burst, 0.5, SURGE_HIT * 2 + index * 0.06)
                  : undefined
              }
              className="flex h-7 max-w-full items-center gap-2 rounded-full bg-background pr-3 pl-1.5 text-[13px] font-medium shadow-xs ring-1 ring-foreground/5 transition-shadow group-hover:ring-primary/30"
            >
              <span className="grid size-5 shrink-0 place-items-center">{item.icon}</span>
              <span className="truncate">{item.label}</span>
            </motion.span>
          ))}
          {items.length > VISIBLE ? (
            <span className="px-2 text-xs text-muted-foreground tabular-nums">
              +{items.length - VISIBLE} weitere
            </span>
          ) : null}
        </>
      ) : (
        <span
          data-flow-side={side}
          data-flow-key="empty"
          data-flow-live="false"
          className="flex h-8 items-center gap-1.5 rounded-full bg-primary px-3.5 text-[13px] font-medium text-primary-foreground transition-colors group-hover:bg-primary/90"
        >
          <Plus className="size-3.5" />
          {empty}
        </span>
      )}
    </button>
  );

  const beams = (side: Side) => {
    if (!geometry) return null;
    const nodes = geometry.nodes.filter((node) => node.side === side);
    const hubEdge = geometry.hubRadius + 7;
    return (
      <g
        className="transition-opacity duration-300"
        opacity={hovered === side ? 1 : hovered ? 0.35 : 0.8}
      >
        {nodes.map((node, index) => {
          const spread = (index - (nodes.length - 1) / 2) * 9;
          const chipX = side === "clients" ? node.x + 7 : node.x - 7;
          const hubX = side === "clients" ? geometry.hubX - hubEdge : geometry.hubX + hubEdge;
          const hubY = geometry.hubY + spread;
          const fromX = side === "clients" ? chipX : hubX;
          const fromY = side === "clients" ? node.y : hubY;
          const toX = side === "clients" ? hubX : chipX;
          const toY = side === "clients" ? hubY : node.y;
          const middle = (fromX + toX) / 2;
          const path = `M${fromX} ${fromY}C${middle} ${fromY} ${middle} ${toY} ${toX} ${toY}`;
          const id = `mcp-flow-${side}-${index}`;
          const delay = (side === "clients" ? 0 : CYCLE * TRAVEL) + index * STAGGER;
          const light = (length: number): CSSProperties =>
            ({
              strokeDasharray: `${length} 3`,
              animationDelay: `${delay}s`,
              "--mcp-beam-from": length + 0.02,
              "--mcp-beam-to": length - 1.24,
            }) as CSSProperties;
          if (!node.live) {
            return (
              <motion.path
                key={`${node.key}-idle`}
                d={path}
                fill="none"
                stroke="var(--muted-foreground)"
                strokeWidth={1}
                strokeDasharray="2 5"
                strokeLinecap="round"
                initial={reduce ? false : { opacity: 0 }}
                animate={{ opacity: 0.45 }}
                transition={{ duration: 0.6, delay: 0.2 }}
              />
            );
          }
          const hot = running(node);
          const surgeDelay = side === "clients" ? 0 : SURGE_HIT;
          return (
            <g key={node.key}>
              <linearGradient id={id} gradientUnits="userSpaceOnUse" x1={chipX} x2={hubX}>
                <stop offset="0" stopColor="var(--primary)" stopOpacity={0.12} />
                <stop offset="1" stopColor="var(--primary)" stopOpacity={0.6} />
              </linearGradient>
              <motion.path
                d={path}
                fill="none"
                stroke={`url(#${id})`}
                strokeWidth={hovered === side ? 1.5 : 1}
                initial={reduce ? false : { pathLength: 0, opacity: 0 }}
                animate={{ pathLength: 1, opacity: 1 }}
                transition={{ duration: 0.9, ease: EASE, delay: 0.25 + index * 0.08 }}
              />
              <motion.circle
                cx={chipX}
                cy={node.y}
                r={2}
                fill="var(--primary)"
                initial={reduce ? false : { opacity: 0 }}
                animate={{ opacity: 0.55 }}
                transition={{ duration: 0.4, delay: 0.2 + index * 0.08 }}
              />
              {reduce ? null : (
                <>
                  <path
                    d={path}
                    pathLength={1}
                    fill="none"
                    stroke="var(--primary)"
                    strokeOpacity={0.3}
                    strokeWidth={1.5}
                    className="animate-mcp-beam"
                    style={light(0.26)}
                  />
                  <path
                    d={path}
                    pathLength={1}
                    fill="none"
                    stroke="var(--primary)"
                    strokeOpacity={0.65}
                    strokeWidth={1.5}
                    className="animate-mcp-beam"
                    style={light(0.12)}
                  />
                  <path
                    d={path}
                    pathLength={1}
                    fill="none"
                    stroke="var(--primary)"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    className="animate-mcp-beam"
                    style={light(0.015)}
                  />
                </>
              )}
              {hot && !reduce ? (
                <g key={burst}>
                  <path
                    d={path}
                    fill="none"
                    stroke="var(--mcp-surge)"
                    strokeWidth={2}
                    className="mcp-surge-glow"
                  />
                  <path
                    d={path}
                    pathLength={1}
                    fill="none"
                    stroke="var(--mcp-surge)"
                    strokeWidth={2.5}
                    strokeLinecap="round"
                    className="mcp-surge"
                    style={{ animationDelay: `${surgeDelay + index * 0.06}s` }}
                  />
                </g>
              ) : null}
            </g>
          );
        })}
      </g>
    );
  };

  return (
    <div
      ref={rootRef}
      data-tour="mcp-flow"
      style={impact ? hit("mcp-shake", burst, 0.45, SURGE_HIT) : undefined}
      className="mcp-flow relative transform-gpu overflow-hidden rounded-3xl bg-muted/30 [contain:layout_paint]"
    >
      <div
        aria-hidden
        className="pointer-events-none absolute inset-0 bg-[radial-gradient(var(--border)_1px,transparent_1px)] [mask-image:radial-gradient(ellipse_at_center,black_10%,transparent_70%)] bg-size-[18px_18px]"
      />
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute top-1/2 left-1/2 h-full w-[min(70%,44rem)] -translate-x-1/2 -translate-y-1/2 bg-[radial-gradient(closest-side,color-mix(in_oklab,var(--primary)_16%,transparent),transparent)] transition-opacity duration-700",
          enabled ? "opacity-60 dark:opacity-100" : "opacity-0",
        )}
      />
      {geometry ? (
        <svg
          aria-hidden
          className="pointer-events-none absolute inset-0"
          width={geometry.width}
          height={geometry.height}
        >
          {beams("clients")}
          {beams("connections")}
        </svg>
      ) : null}
      <div className="relative grid min-h-44 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-[clamp(2.5rem,11vw,12rem)] px-4 py-4 sm:px-8">
        {column(
          "clients",
          "Clients",
          registered.map((client) => {
            const logo = mcpClientSvg(client.id);
            return {
              key: client.id,
              icon: logo ? (
                <ThesvgIcon svg={logo} className="size-4" />
              ) : (
                <Terminal className="size-4" />
              ),
              label: client.name,
            };
          }),
          "Client eintragen",
        )}
        <div className="flex flex-col items-center gap-2.5">
          <motion.div
            ref={hubRef}
            initial={reduce ? false : { opacity: 0, scale: 0.85 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ duration: 0.6, ease: EASE }}
            className="relative size-[76px]"
          >
            {enabled && !reduce ? (
              <>
                <span className="absolute inset-0 animate-mcp-pulse rounded-[24px] ring-1 ring-primary/40" />
                <span className="absolute inset-0 animate-mcp-pulse rounded-[24px] ring-1 ring-primary/40 [animation-delay:1.7s]" />
              </>
            ) : null}
            {impact ? (
              <span
                key={burst}
                className="absolute inset-0 rounded-[24px] ring-2 ring-[var(--mcp-surge)]"
                style={{ animation: `mcp-shockwave 0.7s ease-out ${SURGE_HIT}s both` }}
              />
            ) : null}
            <div
              style={impact ? hit("mcp-impact", burst, 0.55, SURGE_HIT) : undefined}
              className={cn(
                "relative size-full overflow-hidden rounded-[24px] p-[1.5px] shadow-lg transition-colors duration-500",
                enabled ? "bg-primary/25 shadow-primary/15" : "bg-foreground/10 shadow-transparent",
              )}
            >
              {enabled ? (
                <span
                  className={cn(
                    "absolute -inset-1/2 bg-[conic-gradient(transparent_0_60%,var(--primary))]",
                    !reduce && "mcp-flow-spin animate-[spin_5s_linear_2]",
                  )}
                />
              ) : null}
              <div className="relative grid size-full place-items-center rounded-[22.5px] bg-background">
                <AppLogo
                  alt=""
                  className={cn(
                    "size-11 transition-[filter,opacity] duration-500",
                    !enabled && "opacity-50 grayscale",
                  )}
                />
              </div>
            </div>
          </motion.div>
          <span className="flex items-center gap-1.5 text-xs font-medium">
            <span
              className={cn(
                "size-1.5 rounded-full transition-colors",
                enabled ? "bg-emerald-500" : "bg-amber-500",
              )}
            />
            <span className={cn(!enabled && "text-muted-foreground")}>l8db</span>
          </span>
        </div>
        {column(
          "connections",
          "Datenbanken",
          exposed.map((connection) => ({
            key: connection.id,
            icon: (
              <ProviderLogo
                providerId={providerFor(connection).id}
                kind={connection.kind}
                className="size-4"
              />
            ),
            label: connection.name,
          })),
          "Datenbank freigeben",
        )}
      </div>
    </div>
  );
}
