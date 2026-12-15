import { useEffect, useState } from "react";

export type ThemeChoice = "light" | "dark" | "system";
const KEY = "coachpotato-theme";

const systemDark = () => matchMedia("(prefers-color-scheme: dark)").matches;

function apply(choice: ThemeChoice) {
  const dark = choice === "dark" || (choice === "system" && systemDark());
  document.documentElement.classList.toggle("dark", dark);
  window.dispatchEvent(new Event("coachpotato-theme"));
}

export function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(
    () => (localStorage.getItem(KEY) as ThemeChoice | null) ?? "system",
  );
  useEffect(() => {
    apply(choice);
    if (choice !== "system") return;
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const on = () => apply("system");
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [choice]);
  return {
    choice,
    set(c: ThemeChoice) {
      localStorage.setItem(KEY, c);
      setChoice(c);
    },
  };
}

/** True when the dark class is on <html>; re-renders on theme changes (charts re-theme). */
export function useIsDark(): boolean {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"));
  useEffect(() => {
    const on = () => setDark(document.documentElement.classList.contains("dark"));
    window.addEventListener("coachpotato-theme", on);
    return () => window.removeEventListener("coachpotato-theme", on);
  }, []);
  return dark;
}
