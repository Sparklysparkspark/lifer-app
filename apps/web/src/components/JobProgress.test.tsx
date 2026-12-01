// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "../i18n";
import JobProgress from "./JobProgress";

afterEach(cleanup);

const running = {
  running: true,
  phase: "moving",
  processed: 41200,
  total: 60000,
  downloadedBytes: null,
  totalBytes: null,
  currentItem: null,
  error: null,
  cancelRequested: false,
  cancelled: false,
};

describe("JobProgress", () => {
  it("groups the digits of large counts", () => {
    render(<JobProgress status={running} phases={{ moving: { label: "Moving files", progress: "count" } }} />);
    expect(screen.getByText("Moving files (41,200 of 60,000)")).toBeTruthy();
  });

  it("groups them in the compact row too", () => {
    render(<JobProgress compact status={running} phases={{ moving: { label: "Moving files", progress: "count" } }} />);
    expect(screen.getByText("(41,200 of 60,000)")).toBeTruthy();
  });
});
