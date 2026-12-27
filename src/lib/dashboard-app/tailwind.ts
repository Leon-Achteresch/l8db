import animate from "tw-animate-css?raw";
import { compile } from "tailwindcss";
import theme from "tailwindcss/theme.css?raw";
import utilities from "tailwindcss/utilities.css?raw";
import tokens from "./tokens.css?raw";

const SOURCE = `@layer theme, base, components, utilities;
@layer theme {
${theme}
}
${animate}
${tokens}
@layer utilities {
${utilities}
}`;

export async function createStyler(): Promise<(classes: string[]) => string> {
  const compiler = await compile(SOURCE);
  return (classes) => compiler.build(classes);
}
