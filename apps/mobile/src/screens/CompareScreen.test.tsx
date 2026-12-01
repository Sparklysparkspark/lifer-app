import { describe, expect, it } from "@jest/globals";
import "@testing-library/react-native/matchers";
import { fireEvent, screen, waitFor } from "@testing-library/react-native";
import { harness, nav, renderApp } from "../testing/harness";
import { seedLife } from "../testing/seed";
import { CompareScreen } from "./CompareScreen";

const route = (confirm: boolean) => ({
  params: {
    photo: { uri: "file:///bird.jpg" },
    options: [
      { scientificName: "Cygnus columbianus", percent: 54 },
      { scientificName: "Cygnus olor", percent: 49 },
    ],
    selected: "Cygnus columbianus",
    confirm,
  },
});

describe("CompareScreen", () => {
  it("your photo above the species' reference, chips switch species, Confirm names the one shown", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<CompareScreen route={route(true)} />, h);
    expect(await screen.findByRole("button", { name: "Confirm Tundra Swan" })).toBeOnTheScreen();
    expect(screen.getByLabelText("Your photo")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Mute Swan, 49%" }));
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm Mute Swan" }));
    expect(nav().goBack).toHaveBeenCalled();
    await waitFor(() =>
      expect(nav().navigate).toHaveBeenCalledWith("IdentifyResult", {
        photoUri: "file:///bird.jpg",
        scientificName: "Cygnus olor",
      }),
    );
  });

  it("search finds another species and adds it as a chip", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<CompareScreen route={route(true)} />, h);
    await fireEvent.press(await screen.findByRole("button", { name: "Find another species" }));
    await fireEvent.changeText(screen.getByLabelText("Type a species name"), "teal");
    await fireEvent.press(await screen.findByRole("button", { name: /Eurasian Teal/ }));
    expect(await screen.findByRole("button", { name: "Confirm Eurasian Teal" })).toBeOnTheScreen();
  });

  it("from the viewer it only compares", async () => {
    const h = await harness({ mode: "standalone", seed: seedLife });
    await renderApp(<CompareScreen route={route(false)} />, h);
    await screen.findByLabelText("Your photo");
    expect(screen.queryByRole("button", { name: /Confirm/ })).toBeNull();
    expect(screen.queryByRole("button", { name: "Not this" })).toBeNull();
  });
});
