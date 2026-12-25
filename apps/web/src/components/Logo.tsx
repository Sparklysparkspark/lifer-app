import { useTheme } from "../hooks/useTheme";
import { appBuild, appName } from "../lib/appBuild";
import { useDarkChrome } from "../lib/plugins";

interface LogoProps {
  variant?: "wordmark" | "text" | "icon";
  className?: string;
}

export function Logo({ variant = "wordmark", className }: LogoProps) {
  const { theme } = useTheme();
  const darkChrome = useDarkChrome();
  const dark = theme === "dark" || darkChrome ? "-dark" : "";
  if (appBuild() === "beaver") {
    // shortcut: placeholder mark plus the name as text until Beaver's wordmark art exists.
    const mark = (
      <img src={`/branding/beaver${dark}.png`} alt={variant === "icon" ? appName() : ""} className={className} />
    );
    if (variant === "icon") return mark;
    return (
      <span className="inline-flex items-center gap-2 text-title-3 font-semibold text-ink" aria-label={appName()}>
        {mark}
        {appName()}
      </span>
    );
  }
  const file = variant === "wordmark" ? "wordmark" : variant === "text" ? "text-logo" : "icon";
  return <img src={`/branding/${file}${dark}.png`} alt="Lifer" className={className} />;
}
