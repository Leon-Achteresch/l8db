/// <reference types="vite/client" />

declare module "monaco-editor/languages/definitions/sql/sql" {
  import type { languages } from "monaco-editor";
  export const conf: languages.LanguageConfiguration;
  export const language: languages.IMonarchLanguage;
}

declare module "monaco-editor/languages/definitions/javascript/javascript" {
  import type { languages } from "monaco-editor";
  export const conf: languages.LanguageConfiguration;
  export const language: languages.IMonarchLanguage;
}

declare module "monaco-editor/esm/vs/editor/editor.api" {
  export * from "monaco-editor";
}

declare module "lucide/dist/esm/iconsAndAliases.mjs";

declare module "virtual:dashboard-app" {
  export const runtimeUrl: string;
  export const iconsUrl: string;
}
