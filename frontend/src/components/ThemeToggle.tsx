import { IconMoon, IconSun } from "@tabler/icons-react";
import { useTheme } from "./ThemeProvider";

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();

  return (
    <button
      onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
      className="w-[30px] h-[30px] text-muted-foreground hover:text-foreground hover:bg-muted rounded-md transition-colors flex items-center justify-center relative overflow-hidden"
      title="Switch theme"
    >
      <IconSun className="h-4 w-4 rotate-0 scale-100 transition-transform dark:-rotate-90 dark:scale-0" stroke={1.75} />
      <IconMoon
        className="absolute h-4 w-4 rotate-90 scale-0 transition-transform dark:rotate-0 dark:scale-100"
        stroke={1.75}
      />
      <span className="sr-only">Switch theme</span>
    </button>
  );
}
