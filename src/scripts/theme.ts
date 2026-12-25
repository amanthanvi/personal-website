const STORAGE_KEY = "theme";
type Theme = "auto" | "light" | "dark";
type ResolvedTheme = "light" | "dark";

/**
 * The theme on screen, set before first paint by the head script. Storage can disagree:
 * it may be blocked, or changed by another tab.
 */
export function currentTheme(): ResolvedTheme {
  return document.documentElement.dataset.resolved === "dark" ? "dark" : "light";
}

function systemTheme(): ResolvedTheme {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

function applyTheme(theme: Theme): void {
  const resolved = theme === "auto" ? systemTheme() : theme;
  document.documentElement.setAttribute("data-theme", theme);
  document.documentElement.setAttribute("data-resolved", resolved);
  document.documentElement.style.colorScheme = resolved;
}

/** Only an explicit choice is stored; a visitor who never clicks stays on `auto`. */
function persistTheme(theme: Theme): void {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    // localStorage unavailable
  }
}

function withTransition(run: () => void): void {
  const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => void;
  };

  if (!reduced && typeof doc.startViewTransition === "function") {
    doc.startViewTransition(run);
    return;
  }
  run();
}

/** Flip explicit light ↔ dark. Read inside the callback, so quick repeat clicks each flip once. */
export function toggleTheme(): void {
  withTransition(() => {
    const next = currentTheme() === "dark" ? "light" : "dark";
    persistTheme(next);
    applyTheme(next);
  });
}

export function initThemeToggle(): void {
  window
    .matchMedia("(prefers-color-scheme: dark)")
    .addEventListener("change", () => {
      if (document.documentElement.dataset.theme === "auto") {
        applyTheme("auto");
      }
    });
}
