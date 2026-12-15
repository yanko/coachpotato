// Apply the saved theme before first paint (no flash). Mirrors src/lib/theme.ts.
(() => {
  const t = localStorage.getItem("coachpotato-theme") || "system";
  const dark =
    t === "dark" || (t === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
})();
