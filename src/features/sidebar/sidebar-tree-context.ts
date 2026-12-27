import { createContext, useContext } from "react";

export const SidebarTreeContext = createContext<"browse" | "search" | null>(null);

export const useInSidebarTree = () => useContext(SidebarTreeContext) !== null;
