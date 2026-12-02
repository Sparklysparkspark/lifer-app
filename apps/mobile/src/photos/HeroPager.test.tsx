import { describe, expect, it } from "@jest/globals";
import "@testing-library/react-native/matchers";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { Text } from "react-native";
import { harness, renderApp } from "../testing/harness";
import { HeroPager } from "./HeroPager";

describe("HeroPager", () => {
  it("shows the cover overlay only on the card photo's page while it is showing", async () => {
    const h = await harness({ mode: "standalone" });
    await renderApp(
      <HeroPager
        ids={["p-cover", "p-other"]}
        height={300}
        groupIcon="birds"
        groupColor="#000"
        species={{ name: "Cygnus olor", cover: "p-cover", crop: null }}
        coverOverlay={<Text>speaker</Text>}
        onOpen={() => undefined}
      />,
      h,
    );
    expect(screen.getAllByText("speaker")).toHaveLength(1);
    // A page's event bubbles up to the pager's list.
    const swipeTo = (x: number) =>
      act(() =>
        fireEvent(screen.getAllByRole("imagebutton")[0], "momentumScrollEnd", {
          nativeEvent: { contentOffset: { x, y: 0 } },
        }),
      );
    await swipeTo(390);
    expect(screen.queryByText("speaker")).toBeNull();
    await swipeTo(0);
    expect(screen.getByText("speaker")).toBeOnTheScreen();
  });
});
