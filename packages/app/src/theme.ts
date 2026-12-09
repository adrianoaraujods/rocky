import { useCallback, useLayoutEffect, useState } from "react";

export type Theme = "light" | "dark";

/** The theme the OS asks for. Rocky has no saved theme preference yet. */
export function systemTheme(): Theme {
  return typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

/** Applies the theme as the `dark` class on `<html>`, which the token layer in `@rocky/ui` keys off. */
export function useTheme(initialTheme: Theme) {
  const [theme, setTheme] = useState<Theme>(initialTheme);

  useLayoutEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
  }, [theme]);

  const toggleTheme = useCallback(() => {
    setTheme((current) => (current === "dark" ? "light" : "dark"));
  }, []);

  return { theme, toggleTheme };
}
