// Themes — the only styling the engine knows. No CSS, no variables: colors
// travel inside the Frame so the renderer never reads the DOM for style.

export type ThemeName = "dark" | "light";

export interface ThemeColors {
  background: string;
  surface: string;
  text: string;
  textMuted: string;
  grid: string;
  axis: string;
  crosshair: string;
  up: string;
  down: string;
  gapQuiet: string;
  gapLoud: string;
  stale: string;
  flash: string;
  session: string;
  markerBuy: string;
  markerSell: string;
  markerInfo: string;
  /** series/comparison color order */
  palette: string[];
  legendBackground: string;
}

export const THEMES: Record<ThemeName, ThemeColors> = {
  dark: {
    background: "#0b0e11",
    surface: "#151a21",
    text: "#e6e8eb",
    textMuted: "#8b949e",
    grid: "#1f2630",
    axis: "#2b3440",
    crosshair: "#3d7bff",
    up: "#26a69a",
    down: "#ef5350",
    gapQuiet: "#242c37",
    gapLoud: "#7a4a45",
    stale: "#4a5260",
    flash: "#f5c542",
    session: "#2962ff",
    markerBuy: "#26a69a",
    markerSell: "#ef5350",
    markerInfo: "#2962ff",
    palette: ["#2962ff", "#ff9800", "#e91e63", "#9c27b0", "#00bcd4", "#fdd835", "#66bb6a", "#b0bec5"],
    legendBackground: "#151a21",
  },
  light: {
    background: "#ffffff",
    surface: "#f5f7fa",
    text: "#1c2128",
    textMuted: "#6a737d",
    grid: "#e6e9ee",
    axis: "#d0d7de",
    crosshair: "#0969da",
    up: "#0f9d8a",
    down: "#e04a3f",
    gapQuiet: "#eef1f5",
    gapLoud: "#e8b4b0",
    stale: "#9aa3ad",
    flash: "#a16207",
    session: "#0969da",
    markerBuy: "#0f9d8a",
    markerSell: "#e04a3f",
    markerInfo: "#0969da",
    palette: ["#0969da", "#bc4c00", "#bf3989", "#8250df", "#1a7f37", "#b58900", "#087f8c", "#57606a"],
    legendBackground: "#f5f7fa",
  },
};

/** A name picks a theme; a partial palette merges over `THEMES.dark`. */
export function resolveTheme(theme?: ThemeName | Partial<ThemeColors>): ThemeColors {
  if (theme === undefined) return THEMES.dark;
  if (typeof theme === "string") return THEMES[theme];
  return { ...THEMES.dark, ...theme };
}
