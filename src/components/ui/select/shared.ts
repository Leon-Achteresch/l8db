"use client";

import * as React from "react";
import type { SelectItem } from "./select-item";

export const SEARCH_MIN_ITEMS = 8;

export const WINDOW_MIN_ITEMS = 200;

export const SelectSearchContext = React.createContext("");

export const SelectClosedValueContext = React.createContext<string | null>(null);

export const SelectCurrentValueContext = React.createContext("");

export type SelectItemElement = React.ReactElement<React.ComponentProps<typeof SelectItem>>;
