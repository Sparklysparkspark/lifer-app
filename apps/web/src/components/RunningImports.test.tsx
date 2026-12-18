// @vitest-environment jsdom
// Every import running, each with its own progress, Pause or Resume, and Cancel (Clear once done).
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { ImportJob } from "../lib/importJobs";
import RunningImports from "./RunningImports";

const control = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../lib/importJobs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../lib/importJobs")>()),
  controlImportJob: control,
}));

const job = (over: Partial<ImportJob>): ImportJob => ({
  id: "a",
  kind: "folder",
  paths: ["/Users/me/Pictures/2024 Animals"],
  state: "running",
  found: 0,
  processed: 0,
  total: 0,
  error: null,
  scope: "import",
  ...over,
});

describe("RunningImports", () => {
  it("says what each is doing, in its own words", () => {
    render(
      <RunningImports
        jobs={[
          job({ id: "a", state: "scanning", found: 1820 }),
          job({ id: "b", paths: ["/Volumes/Card/Birds"], processed: 120, total: 3600 }),
          job({ id: "c", paths: ["/x/Paused"], state: "paused", processed: 5, total: 9 }),
          job({ id: "d", kind: "library", paths: ["/a/One", "/a/Two", "/a/Three"], state: "done" }),
          job({ id: "e", paths: ["/Volumes/Gone/Trip"], state: "offline" }),
        ]}
      />,
    );
    expect(screen.getByRole("heading", { name: "Running imports" })).toBeTruthy();
    expect(screen.getByText("1,820 photos found so far")).toBeTruthy();
    expect(screen.getByText("Reading 120 of 3,600")).toBeTruthy();
    expect(screen.getByText("Paused at 5 of 9")).toBeTruthy();
    expect(screen.getByText("One and 2 more")).toBeTruthy();
    expect(screen.getByText("Done")).toBeTruthy();
    expect(screen.getByText("Waiting for its drive")).toBeTruthy();
    // Finished ones are cleared rather than cancelled, and can't be paused.
    expect(screen.getAllByRole("button", { name: "Clear" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(4);
  });

  it("says when it's still finding photos or copying an app's folder, which can only be cancelled", () => {
    render(
      <RunningImports
        jobs={[
          job({ id: "a", state: "scanning" }),
          job({
            id: "b",
            paths: ["/Users/me/Desktop"],
            state: "copying",
            processed: 1_200_000_000,
            total: 6_900_000_000,
          }),
        ]}
      />,
    );
    expect(screen.getByText("Finding photos…")).toBeTruthy();
    expect(screen.getByText("Copying photos: 1.2 GB of 6.9 GB")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Pause" })).toHaveLength(1);
    expect(screen.getAllByRole("button", { name: "Cancel" })).toHaveLength(2);
  });

  it("pauses, resumes and cancels each on its own", () => {
    render(<RunningImports jobs={[job({ id: "a" }), job({ id: "b", state: "paused" })]} compact />);
    expect(screen.getByRole("heading", { name: "2 imports running" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    fireEvent.click(screen.getAllByRole("button", { name: "Cancel" })[1]);
    expect(control.mock.calls).toEqual([
      ["a", "pause"],
      ["b", "resume"],
      ["b", "cancel"],
    ]);
  });
});
