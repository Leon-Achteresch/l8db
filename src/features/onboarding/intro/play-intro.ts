import {
  type AnimationSequence,
  animate,
  cancelFrame,
  type DOMKeyframesDefinition,
  type FrameData,
  frame,
  type SegmentTransitionOptions,
  type SequenceTime,
} from "motion/react";
import { EASE_IN, EASE_OUT } from "@/lib/ease";
import { DATABASES } from "./databases";
import { EFFECTS_END, paintEffects } from "./paint-effects";
import {
  at,
  badge,
  bake,
  CAMERA,
  CROUCH,
  END,
  ejectionFrames,
  FPS,
  hero,
  heroOffset,
  LANDINGS,
  PAN,
  type Point,
  panOf,
  SLAM,
  type Stage,
  screen,
  shake,
  tower,
  transformOf,
} from "./score";

const EXPO_OUT = [0.16, 1, 0.3, 1] as const;
const BACK_OUT = [0.34, 1.56, 0.64, 1] as const;
const RUN = CAMERA + at(70);
const CALM = 4;
const PATIENCE = 1200;

export function playIntro(root: HTMLElement, stage: Stage, onDone: () => void) {
  const all = (name: string) => [...root.querySelectorAll<HTMLElement>(`[data-intro="${name}"]`)];
  const opening: AnimationSequence = [];
  const assembly: AnimationSequence = [];
  let sequence = opening;
  const styled: [HTMLElement, string[]][] = [];
  const add = (
    elements: HTMLElement[],
    keyframes: (index: number) => DOMKeyframesDefinition,
    timing: (index: number) => SegmentTransitionOptions & { at: SequenceTime },
  ) => {
    for (const [index, element] of elements.entries()) {
      const definition = keyframes(index);
      sequence.push([element, definition, timing(index)]);
      styled.push([element, Object.keys(definition)]);
    }
  };
  const track = (
    elements: HTMLElement[],
    from: number,
    to: number,
    pose: (time: number, index: number) => string,
  ) => {
    const tracks = elements.map((_, index) => bake(from, to, (time) => pose(time, index)));
    add(
      elements,
      (index) => ({ transform: tracks[index].frames }),
      (index) => ({
        at: from,
        duration: to - from,
        times: tracks[index].times,
        ease: "linear",
      }),
    );
  };

  const box = (element: Element) => {
    const { left, top, width, height } = element.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2, width, height };
  };
  const badges = DATABASES.flatMap(({ id }) => all(`badge-${id}`));
  const fades = badges.map((element) => Number(getComputedStyle(element).opacity));
  const slots: Point[] = badges.map(box);
  const logo = box(all("logo")[0]);
  const headline = all("headline")[0];
  const [first, second] = [box(all("sentence-all")[0]), box(all("sentence-one")[0])];
  const title = box(headline);
  const wrapped = Math.abs(first.y - second.y) > 4;
  const aside = wrapped ? 0 : stage.center - first.x;
  const lowered = stage.floor + stage.tilt + 62 * stage.unit + title.height / 2 - title.y;

  const stack = Array.from({ length: Math.round(SLAM * FPS) + 1 }, (_, index) =>
    tower(at(index), stage),
  );
  const ejected = ejectionFrames(stage, stack);
  const discAt = (time: number, last = stack.length - 1) =>
    stack[Math.min(last, Math.round(time * FPS))];

  const rise = stage.height / 2 + 90;
  add(
    all("boot-mark"),
    () => ({
      transform: [
        "translateY(0px) scale(1, 1)",
        "translateY(5px) scale(1.24, 0.66)",
        "translateY(5px) scale(1.24, 0.66)",
        `translateY(${-rise}px) scale(0.7, 1.7)`,
      ],
    }),
    () => ({
      at: CROUCH,
      duration: at(26),
      times: [0, 0.42, 0.54, 1],
      ease: ["easeInOut", "linear", EASE_IN],
    }),
  );
  add(
    all("boot-box"),
    () => ({
      transform: [
        "translateY(0px) scale(1, 1)",
        "translateY(5px) scale(1.08, 0.84)",
        "translateY(5px) scale(1.08, 0.84)",
        "translateY(16px) scale(1.5, 0.05)",
      ],
      opacity: [1, 1, 1, 0],
    }),
    () => ({
      at: CROUCH,
      duration: at(26),
      times: [0, 0.42, 0.54, 1],
      ease: ["easeInOut", "linear", EASE_OUT],
    }),
  );
  add(
    all("boot-name"),
    () => ({
      transform: ["translateY(0px)", "translateY(4px)", "translateY(22px)"],
      opacity: [1, 1, 0],
    }),
    () => ({ at: CROUCH, duration: at(24), times: [0, 0.55, 1], ease: EASE_OUT }),
  );

  track(all("disc"), 0, SLAM, (time, index) => transformOf(discAt(time)[index]));
  add(
    all("disc"),
    () => ({ opacity: [1, 0] }),
    () => ({ at: SLAM, duration: at(1), ease: "linear" }),
  );
  track(badges, 0, END, (time, index) =>
    transformOf(
      badge(
        time,
        index,
        at(ejected[index]),
        discAt(time, ejected[index])[index],
        stage,
        slots[index],
      ),
      slots[index],
    ),
  );
  add(
    badges,
    (index) => ({ opacity: [1, fades[index]] }),
    () => ({ at: CAMERA + 0.2, duration: 0.6, ease: "easeInOut" }),
  );
  track(all("hero"), 0, END, (time) => transformOf(hero(time, stage, logo, logo.width)));
  add(
    all("tile"),
    () => ({ transform: ["scale(0.5)", "scale(1.09)", "scale(0.975)", "scale(1)"] }),
    () => ({
      at: SLAM,
      duration: 0.55,
      times: [0, 0.34, 0.66, 1],
      ease: ["easeOut", "easeInOut", "easeOut"],
    }),
  );
  add(
    all("tile"),
    () => ({ opacity: [0, 1] }),
    () => ({ at: SLAM - at(1), duration: at(1), ease: "linear" }),
  );
  add(
    all("logo"),
    () => ({ opacity: [0, 1] }),
    () => ({ at: CAMERA + PAN, duration: at(1), ease: "linear" }),
  );
  add(
    all("hero"),
    () => ({ opacity: [1, 0] }),
    () => ({ at: CAMERA + PAN + at(2), duration: at(14), ease: "linear" }),
  );
  add(
    all("glint"),
    () => ({ transform: ["translateX(-130%) skewX(-12deg)", "translateX(330%) skewX(-12deg)"] }),
    () => ({ at: SLAM + 0.28, duration: 0.75, ease: [0.4, 0, 0.3, 1] }),
  );

  const ground = `translate(${stage.center}px, ${stage.floor}px)`;
  add(
    all("shadow"),
    () => ({
      transform: [
        `${ground} scale(0.5)`,
        `${ground} scale(1)`,
        `${ground} scale(1.5)`,
        `${ground} scale(1.5)`,
      ],
      opacity: [0, 0.75, 1, 0],
    }),
    () => ({
      at: LANDINGS[0] - at(8),
      duration: CAMERA + at(20) - LANDINGS[0] + at(8),
      times: [0, 0.62, 0.78, 1],
      ease: "linear",
    }),
  );
  const middle = `translate(${stage.center}px, ${stage.floor - heroOffset(stage)}px)`;
  add(
    all("glow"),
    () => ({
      transform: [`${middle} scale(1.2)`, `${middle} scale(4)`, `${middle} scale(5)`],
      opacity: [0, 0.42, 0],
    }),
    () => ({ at: SLAM - at(1), duration: 0.8, times: [0, 0.16, 1], ease: "easeOut" }),
  );

  track([headline], 0, END, (time) => {
    const pan = panOf(time, 0.05);
    const slide =
      time < SLAM ? 0 : 1 - Math.exp(-9.5 * (time - SLAM)) * Math.cos(9 * (time - SLAM));
    return `translate(${aside * (1 - slide)}px, ${lowered * (1 - pan) + shake(time, stage) * 0.7}px)`;
  });
  add(
    all("letter-all"),
    () => ({ transform: ["translateY(115%) rotate(9deg)", "translateY(0%) rotate(0deg)"] }),
    (index) => ({ at: LANDINGS[0] + index * 0.032, duration: 0.7, ease: EXPO_OUT }),
  );
  add(
    all("letter-all"),
    (index) => ({
      transform: [
        "translateY(0%)",
        `translateY(${-22 - (index % 3) * 5}%)`,
        "translateY(0%)",
        "translateY(-5%)",
        "translateY(0%)",
      ],
    }),
    (index) => ({
      at: SLAM + (16 - index) * 0.011,
      duration: 0.46,
      times: [0, 0.32, 0.66, 0.82, 1],
      ease: ["easeOut", "easeIn", "easeOut", "easeIn"],
    }),
  );
  add(
    all("sentence-all"),
    () => ({ opacity: [1, 0.55] }),
    () => ({ at: SLAM + 0.1, duration: 0.5, ease: EASE_OUT }),
  );
  add(
    all("letter-one"),
    () => ({ transform: ["translateY(125%) scaleY(1.3)", "translateY(0%) scaleY(1)"] }),
    (index) => ({ at: SLAM + 0.03 + index * 0.024, duration: 0.5, ease: BACK_OUT }),
  );

  add(
    all("action"),
    () => ({
      transform: [
        "translateY(34px) scale(0)",
        "translateY(34px) scale(0.86)",
        "translateY(0px) scale(1)",
      ],
      opacity: [0, 1],
    }),
    (index) => ({
      at: CAMERA + at(38) + index * 0.08,
      duration: 0.55,
      times: [0, 0.01, 1],
      ease: ["linear", BACK_OUT],
      opacity: { duration: 0.25, times: [0, 1], ease: "easeOut" },
    }),
  );

  sequence = assembly;
  track(all("preview"), CAMERA, END, (time) => screen(time, stage.height));
  add(
    all("preview"),
    () => ({ opacity: [0, 1] }),
    () => ({ at: CAMERA + at(8), duration: 0.14, ease: "linear" }),
  );
  add(
    all("rail"),
    () => ({ transform: ["scale(0.2)", "scale(1)"], opacity: [0, 1] }),
    (index) => ({
      at: CAMERA + at(26) + index * 0.03,
      duration: 0.4,
      ease: BACK_OUT,
      opacity: { duration: 0.12, ease: "linear" },
    }),
  );
  add(
    all("tree"),
    () => ({ transform: ["translateX(-26px)", "translateX(0px)"], opacity: [0, 1] }),
    (index) => ({
      at: CAMERA + at(30) + index * 0.035,
      duration: 0.5,
      ease: EXPO_OUT,
      opacity: { duration: 0.2, ease: "linear" },
    }),
  );
  const type = (index: number) => ({
    at: CAMERA + at(42) + index * at(9),
    duration: at(9),
    ease: "linear" as const,
  });
  add(all("sql"), () => ({ transform: ["translateX(-101%)", "translateX(0%)"] }), type);
  add(all("sql-text"), () => ({ transform: ["translateX(101%)", "translateX(0%)"] }), type);
  add(
    all("run"),
    () => ({ transform: ["scale(1)", "scale(0.88)", "scale(1.05)", "scale(1)"] }),
    () => ({
      at: RUN,
      duration: 0.36,
      times: [0, 0.3, 0.7, 1],
      ease: ["easeOut", "easeOut", "easeInOut"],
    }),
  );
  const [table] = all("table");
  const tableBox = table.getBoundingClientRect();
  const edges = new Set(
    Array.from(table.querySelector(".grid")?.children ?? [], (cell) =>
      Math.round(
        (100 * (tableBox.bottom - cell.getBoundingClientRect().bottom)) / (tableBox.height || 1),
      ),
    ),
  );
  const steps = [100, ...edges, 0];
  const reveal = (sign: string) => ({
    transform: steps.flatMap((edge) => Array(2).fill(`translateY(${sign}${edge}%)`)),
  });
  const stream = () => ({
    at: RUN + at(7),
    duration: END - RUN - at(7),
    times: steps.flatMap((_, index) => [index / steps.length, (index + 0.8) / steps.length]),
    ease: "linear" as const,
  });
  add(all("rows"), () => reveal("-"), stream);
  add([table], () => reveal(""), stream);

  const canvas = all("effects")[0] as HTMLCanvasElement;
  const context = canvas.getContext("2d");
  const ratio = Math.min(2, window.devicePixelRatio);
  canvas.width = stage.width * ratio;
  canvas.height = stage.height * ratio;
  if (context) {
    const { color } = getComputedStyle(canvas);
    context.scale(ratio, ratio);
    context.fillStyle = color;
    context.strokeStyle = color;
  }

  const stageControls = animate(opening);
  const previewControls = animate(assembly);
  const timelines = [stageControls, previewControls];
  for (const controls of timelines) controls.pause();
  const deadline = performance.now() + PATIENCE;
  let calm = 0;
  const paint = ({ delta }: FrameData) => {
    if (calm < CALM) {
      calm = performance.now() > deadline ? CALM : delta < 24 ? calm + 1 : 0;
      if (calm === CALM) for (const controls of timelines) controls.play();
      return;
    }
    const { time } = stageControls;
    if (context) paintEffects(context, time, stage, stack);
    if (time > EFFECTS_END) cancelFrame(paint);
  };
  frame.render(paint, true);

  let ended = false;
  let timer = 0;
  const finish = () => {
    if (!ended) onDone();
  };
  void previewControls.then(finish);
  return {
    end: () => {
      ended = true;
      window.clearTimeout(timer);
      cancelFrame(paint);
      for (const controls of timelines) controls.cancel();
      for (const [element, names] of styled)
        for (const name of names) element.style.removeProperty(name);
    },
    hurry: () => {
      for (const controls of timelines) controls.speed = 5;
    },
    leave: () => {
      cancelFrame(paint);
      stageControls.pause();
      const time = Math.max(previewControls.time, CAMERA);
      previewControls.time = time;
      previewControls.speed = 1.4;
      previewControls.play();
      timer = window.setTimeout(finish, ((END - time) / 1.4) * 1000 + 100);
    },
  };
}
