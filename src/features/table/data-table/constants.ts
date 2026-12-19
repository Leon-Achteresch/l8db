import {
  AutoScroller,
  type DragDropManagerInput,
  Feedback,
  PointerActivationConstraints,
} from "@dnd-kit/dom";
import { PointerSensor } from "@dnd-kit/react";

export const headerSensors = [
  PointerSensor.configure({
    activationConstraints: () => [new PointerActivationConstraints.Distance({ value: 5 })],
    preventActivation: (event) => {
      const target = event.target;
      if (!(target instanceof Element)) return false;
      if (target.closest("[data-column-resize]")) return true;
      return event.pointerType === "touch" && !target.closest("[data-column-grip]");
    },
  }),
];

export const headerDragPlugins = [Feedback.configure({ feedback: "none" })];

export const headerDragManagerPlugins: DragDropManagerInput["plugins"] = (defaults) =>
  defaults.filter((plugin) => plugin !== AutoScroller);

export const INDEX_COLUMN = "__row_index__";
