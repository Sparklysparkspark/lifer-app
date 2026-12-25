import { describe, expect, it } from "vitest";
import en from "../locales/en.json";
import i18n from "./index";

// Keys where "Lifer" is not the product name: the birding word, a keyword written to files, a folder
// name, Lightroom menu items that exist under that name, and Beaver naming the Lifer app it brings over.
const ALLOWED =
  /^(.*\.lifers|.*\.newLifers|.*\.liferOriginals|.*\.writeTagsDescription|.*\.(installed|done)|onboarding\.modes\.(broughtOver|lifer|bringOver|bringingOver)|settings\.library\.bringOver\..*)$/;

function strings(node: object, path = ""): [string, string][] {
  return Object.entries(node).flatMap(([k, v]) =>
    typeof v === "string" ? [[path + k, v] as [string, string]] : strings(v as object, `${path}${k}.`),
  );
}

describe("the app's name in copy", () => {
  it("is Lifer by default and follows appName", () => {
    const [key] = strings(en).find(([, v]) => v === "Sharing needs a {appName} server") ?? [];
    expect(key).toBeDefined();
    expect(i18n.t(key as never)).toBe("Sharing needs a Lifer server");
    expect(i18n.t(key as never, { appName: "Beaver" })).toBe("Sharing needs a Beaver server");
  });

  it("leaves no literal Lifer outside the birding word and file-level names", () => {
    const literal = strings(en).filter(([k, v]) => /Lifer/.test(v) && !ALLOWED.test(k));
    expect(literal).toEqual([]);
  });
});
