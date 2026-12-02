import { isActive, useImportJobs } from "../lib/importJobs";
import RunningImports from "./RunningImports";

// The imports still running, in the Activity tray on every page, each with its own Pause and Cancel.
export default function ImportJobsTray() {
  const running = useImportJobs().filter(isActive);
  if (running.length === 0) return null;
  return (
    <div className="w-96 max-w-full rounded-panel border border-line bg-surface p-3 shadow-sm">
      <RunningImports jobs={running} compact />
    </div>
  );
}
