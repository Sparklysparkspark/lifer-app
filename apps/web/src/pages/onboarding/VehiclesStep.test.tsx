// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../hooks/useSettings", () => ({ useSettings: () => ({ settings: null, setLocal: vi.fn() }) }));

const { default: VehiclesStep } = await import("./VehiclesStep");

describe("VehiclesStep", () => {
  it("has its own title, not the modes step's question", () => {
    render(<VehiclesStep onDone={vi.fn()} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Your vehicles");
  });
});
