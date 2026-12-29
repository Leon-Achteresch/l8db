import { LOGO_CLIP, type Stage } from "./score";

export function IntroHero({ stage }: { stage: Stage }) {
  return (
    <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
      <div
        data-intro="hero"
        className="absolute top-0 left-0"
        style={{
          width: stage.hero,
          height: stage.hero,
          marginLeft: -stage.hero / 2,
          marginTop: -stage.hero / 2,
        }}
      >
        <div data-intro="tile" className="absolute inset-0 rounded-[22%] bg-[#26292e]" />
        <div
          className="absolute top-0 left-0 size-[512px] origin-top-left"
          style={{ transform: `scale(${stage.hero / 512})` }}
        >
          <img
            src="/logo.png"
            alt=""
            draggable={false}
            className="size-full"
            style={{ clipPath: `path("${LOGO_CLIP}")` }}
          />
        </div>
        <div className="absolute inset-0 overflow-hidden rounded-[22%]">
          <div
            data-intro="glint"
            className="absolute inset-y-0 left-0 w-1/2 bg-[linear-gradient(100deg,transparent,rgb(255_255_255/0.5),transparent)]"
          />
        </div>
      </div>
    </div>
  );
}
