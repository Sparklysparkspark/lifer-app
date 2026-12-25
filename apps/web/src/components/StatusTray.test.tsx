// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../i18n";

const card = (name: string) => () => <div role="status">{name}</div>;
const none = () => null;
vi.mock("./CrashReportSheet", () => ({ default: none }));
vi.mock("./PackDownloadTray", () => ({ default: card("Downloading packs") }));
vi.mock("./TripFileMoveTray", () => ({ default: none }));
vi.mock("./MovedPhotosTray", () => ({ default: none }));
vi.mock("./FilingQueueTray", () => ({ default: card("Connect External SSD") }));
vi.mock("./SetupImportTray", () => ({ default: none }));
vi.mock("./UploadQueueBanner", () => ({ default: none }));
vi.mock("./EbirdImportTray", () => ({ default: none }));
vi.mock("./ApplePhotosTray", () => ({ default: none }));
vi.mock("./ScheduleImportTray", () => ({ default: none }));

const { default: StatusTray, StatusTrayDock } = await import("./StatusTray");

afterEach(cleanup);

describe("StatusTray", () => {
  it("floats folded to an Activity button, and Escape folds it again", () => {
    render(<StatusTray />);
    const toggle = screen.getByRole("button", { name: "Activity 2" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText("Connect External SSD")?.closest(".hidden")).toBeTruthy();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    act(() => toggle.focus());
    fireEvent.keyDown(document, { key: "Escape" });
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("docks in the sidebar without a button when one is showing", () => {
    render(
      <aside data-testid="sidebar">
        <StatusTrayDock />
      </aside>,
    );
    render(<StatusTray />);
    expect(screen.getByTestId("sidebar").textContent).toContain("Connect External SSD");
    expect(screen.queryByRole("button", { name: /Activity/ })).toBeNull();
  });
});
