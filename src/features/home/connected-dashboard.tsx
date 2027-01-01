import { motion, useReducedMotion } from "motion/react";
import { useState } from "react";
import type { SavedConnection } from "@/lib/connections";
import { HomeAtlas } from "./atlas/home-atlas";
import { HomeActions } from "./connected-dashboard/home-actions";
import { HomeIdentity } from "./connected-dashboard/home-identity";
import { HomePinboard } from "./connected-dashboard/home-pinboard";

export function ConnectedDashboard({ connection }: { connection: SavedConnection }) {
  const reduce = useReducedMotion();
  const [editing, setEditing] = useState(false);

  function toggleEditing() {
    setEditing(!editing);
    if (!editing)
      requestAnimationFrame(() =>
        document
          .getElementById("home-pinboard")
          ?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" }),
      );
  }

  return (
    <main
      data-startup="box"
      className="workspace-canvas relative flex-1 overflow-auto"
      data-tour="dashboard"
    >
      <motion.div
        initial={reduce ? false : { opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        className="@container/home mx-auto max-w-[1480px] px-6 py-5"
      >
        <header className="mb-5 flex items-center justify-between gap-4">
          <HomeIdentity connection={connection} />
          <HomeActions editing={editing} onEdit={toggleEditing} />
        </header>
        <HomeAtlas connection={connection} />
        <HomePinboard
          connectionId={connection.id}
          editing={editing}
          onDone={() => setEditing(false)}
        />
      </motion.div>
    </main>
  );
}
