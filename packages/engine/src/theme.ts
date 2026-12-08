/**
 * The colours frames are typeset in, as `#rrggbb`. The names follow the
 * engine's document prelude, which binds them as `theme.<name>` (with `_`
 * spelled `-`) for notes to use.
 */
export type EngineTheme = {
  surface: string
  surface2: string
  surface3: string
  border: string
  borderStrong: string
  text: string
  textSecondary: string
  accent: string
  accentSoft: string
  onAccent: string
  ok: string
  okSoft: string
  warning: string
  warningSoft: string
  danger: string
  dangerSoft: string
  onDanger: string
  info: string
  infoSoft: string
  red: string
  orange: string
  yellow: string
  green: string
  cyan: string
  blue: string
  violet: string
  code: string
}

/** The order of the WASM `ThemeColors` constructor's arguments. */
export const themeColorOrder = [
  "surface",
  "surface2",
  "surface3",
  "border",
  "borderStrong",
  "text",
  "textSecondary",
  "accent",
  "accentSoft",
  "onAccent",
  "ok",
  "okSoft",
  "warning",
  "warningSoft",
  "danger",
  "dangerSoft",
  "onDanger",
  "info",
  "infoSoft",
  "red",
  "orange",
  "yellow",
  "green",
  "cyan",
  "blue",
  "violet",
  "code",
] as const satisfies readonly (keyof EngineTheme)[]

/** The engine's default palette (Typbase's light theme). */
export const lightTheme: EngineTheme = {
  surface: "#f9f9f8",
  surface2: "#f1f3f2",
  surface3: "#e7eae8",
  border: "#dbe0dd",
  borderStrong: "#c6ccc8",
  text: "#293133",
  textSecondary: "#66716f",
  accent: "#1f6f6b",
  accentSoft: "#dfe8e7",
  onAccent: "#f9f9f8",
  ok: "#3f704e",
  okSoft: "#e3e9e4",
  warning: "#85600e",
  warningSoft: "#ebe7dc",
  danger: "#b3443e",
  dangerSoft: "#f1e3e2",
  onDanger: "#f9f9f8",
  info: "#2f6f9f",
  infoSoft: "#e1e8ed",
  red: "#b3443e",
  orange: "#9f5520",
  yellow: "#85600e",
  green: "#3f704e",
  cyan: "#2d7582",
  blue: "#2f6f9f",
  violet: "#6b538f",
  code: "#f1f4f2",
}

/** A dark palette with the same roles. */
export const darkTheme: EngineTheme = {
  surface: "#1b1f20",
  surface2: "#232829",
  surface3: "#2c3233",
  border: "#3a4243",
  borderStrong: "#4b5455",
  text: "#e3e7e5",
  textSecondary: "#a3adab",
  accent: "#6cc4be",
  accentSoft: "#24393a",
  onAccent: "#1b1f20",
  ok: "#7fc093",
  okSoft: "#243228",
  warning: "#d9b25a",
  warningSoft: "#3a3322",
  danger: "#ec8a83",
  dangerSoft: "#3f2726",
  onDanger: "#1b1f20",
  info: "#7fb4e0",
  infoSoft: "#23303b",
  red: "#ec8a83",
  orange: "#e6a06a",
  yellow: "#d9b25a",
  green: "#7fc093",
  cyan: "#72c2cf",
  blue: "#7fb4e0",
  violet: "#b59be0",
  code: "#232829",
}
