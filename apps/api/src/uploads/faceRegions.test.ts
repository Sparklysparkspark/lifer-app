// MWG face regions read from files. Fixtures are synthetic sidecars in the shapes Lightroom,
// digiKam and Photo Mechanic write, with invented names.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeExiftool, readExifTags, readFaceRegions, readFaceRegionsWithSidecar, uprightBox } from "./exif.js";

const xmp = (regions: string, extraNs = "") => `<?xpacket begin="" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
   xmlns:mwg-rs="http://www.metadataworkinggroup.com/schemas/regions/"
   xmlns:stArea="http://ns.adobe.com/xmp/sType/Area#"
   xmlns:stDim="http://ns.adobe.com/xap/1.0/sType/Dimensions#"${extraNs}>
   ${regions}
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;

const region = (area: string, name: string | null, type = "Face") =>
  `<rdf:li rdf:parseType="Resource"><mwg-rs:Area ${area}/>${name === null ? "" : `<mwg-rs:Name>${name}</mwg-rs:Name>`}<mwg-rs:Type>${type}</mwg-rs:Type></rdf:li>`;

const regions = (w: number, h: number, items: string[]) =>
  `<mwg-rs:Regions rdf:parseType="Resource"><mwg-rs:AppliedToDimensions stDim:w="${w}" stDim:h="${h}" stDim:unit="pixel"/><mwg-rs:RegionList><rdf:Bag>${items.join("")}</rdf:Bag></mwg-rs:RegionList></mwg-rs:Regions>`;

const LIGHTROOM = xmp(
  regions(6000, 4000, [
    region('stArea:x="0.5" stArea:y="0.4" stArea:w="0.1" stArea:h="0.2" stArea:unit="normalized"', "Sam Lee"),
    region('stArea:x="0.2" stArea:y="0.3" stArea:w="0.05" stArea:h="0.1" stArea:unit="normalized"', "Pat Ito"),
  ]),
);
// digiKam writes Microsoft's regions too, and leaves an unconfirmed face unnamed.
const DIGIKAM = xmp(
  `${regions(4000, 3000, [
    region('stArea:x="0.25" stArea:y="0.5" stArea:w="0.1" stArea:h="0.2" stArea:unit="normalized"', "Riley Moss"),
    region('stArea:x="0.7" stArea:y="0.5" stArea:w="0.1" stArea:h="0.2" stArea:unit="normalized"', null),
  ])}
   <MP:RegionInfo rdf:parseType="Resource"><MPRI:Regions><rdf:Bag><rdf:li rdf:parseType="Resource"><MPReg:Rectangle>0.2, 0.4, 0.1, 0.2</MPReg:Rectangle><MPReg:PersonDisplayName>Riley Moss</MPReg:PersonDisplayName></rdf:li></rdf:Bag></MPRI:Regions></MP:RegionInfo>`,
  `
   xmlns:MP="http://ns.microsoft.com/photo/1.2/"
   xmlns:MPRI="http://ns.microsoft.com/photo/1.2/t/RegionInfo#"
   xmlns:MPReg="http://ns.microsoft.com/photo/1.2/t/Region#"`,
);
// Photo Mechanic: a pixel area, a blank name and a region that isn't a face.
const PHOTO_MECHANIC = xmp(
  regions(3000, 2000, [
    region('stArea:x="1500" stArea:y="500" stArea:w="300" stArea:h="400" stArea:unit="pixel"', "Alex Kim"),
    region('stArea:x="0.5" stArea:y="0.5" stArea:w="0.1" stArea:h="0.1" stArea:unit="normalized"', "  "),
    region('stArea:x="0.5" stArea:y="0.5" stArea:w="0.1" stArea:h="0.1" stArea:unit="normalized"', "Ball", "Focus"),
  ]),
);

const near = (got: { x: number; y: number; w: number; h: number }, want: typeof got, digits = 5) => {
  for (const k of ["x", "y", "w", "h"] as const) expect(got[k]).toBeCloseTo(want[k], digits);
};

describe("face regions", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(path.join(tmpdir(), "lifer-face-regions-"));
  });
  afterAll(async () => {
    rmSync(dir, { recursive: true, force: true });
    await closeExiftool();
  });

  const read = async (name: string, body: string) => {
    const file = path.join(dir, name);
    writeFileSync(file, body);
    return readExifTags(file);
  };

  it("reads Lightroom's named faces as top-left boxes", async () => {
    const faces = readFaceRegions(await read("lr.xmp", LIGHTROOM), 1);
    expect(faces.map((f) => f.name)).toEqual(["Sam Lee", "Pat Ito"]);
    near(faces[0].region, { x: 0.45, y: 0.3, w: 0.1, h: 0.2 });
    near(faces[1].region, { x: 0.175, y: 0.25, w: 0.05, h: 0.1 });
  });

  it("reads digiKam's MWG faces once and skips an unnamed one", async () => {
    const faces = readFaceRegions(await read("dk.xmp", DIGIKAM), 1);
    expect(faces.map((f) => f.name)).toEqual(["Riley Moss"]);
    near(faces[0].region, { x: 0.2, y: 0.4, w: 0.1, h: 0.2 });
  });

  it("scales Photo Mechanic's pixel areas and skips blank names and other region types", async () => {
    const faces = readFaceRegions(await read("pm.xmp", PHOTO_MECHANIC), 1);
    expect(faces.map((f) => f.name)).toEqual(["Alex Kim"]);
    near(faces[0].region, { x: 0.45, y: 0.15, w: 0.1, h: 0.2 });
  });

  it("turns a portrait photo's boxes upright (orientation 6 and 8)", async () => {
    const tags = await read("lr-turned.xmp", LIGHTROOM);
    // Sam Lee's stored box: x 0.45, y 0.3, w 0.1, h 0.2.
    near(readFaceRegions(tags, 6)[0].region, { x: 0.5, y: 0.45, w: 0.2, h: 0.1 });
    near(readFaceRegions(tags, 8)[0].region, { x: 0.3, y: 0.45, w: 0.2, h: 0.1 });
  });

  it("finds a sidecar's faces for a RAW with none of its own", async () => {
    const raw = path.join(dir, "IMG_0042.CR3");
    writeFileSync(raw, "not really a raw");
    writeFileSync(path.join(dir, "IMG_0042.xmp"), LIGHTROOM);
    const faces = await readFaceRegionsWithSidecar(raw, { Orientation: 6 } as never);
    expect(faces.map((f) => f.name)).toEqual(["Sam Lee", "Pat Ito"]);
    near(faces[0].region, { x: 0.5, y: 0.45, w: 0.2, h: 0.1 });
  });

  // A white box drawn on the stored pixels must land where uprightBox says once the viewer turns the
  // picture by its EXIF orientation.
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("places the box on the upright picture for orientation %i", async (o) => {
    const [W, H] = [200, 100];
    const stored = { x: 0.1, y: 0.2, w: 0.25, h: 0.3 };
    const white = await sharp({
      create: { width: stored.w * W, height: stored.h * H, channels: 3, background: "#fff" },
    })
      .png()
      .toBuffer();
    const jpeg = await sharp({ create: { width: W, height: H, channels: 3, background: "#000" } })
      .composite([{ input: white, left: stored.x * W, top: stored.y * H }])
      .withMetadata({ orientation: o })
      .png()
      .toBuffer();
    const { data, info } = await sharp(jpeg).rotate().greyscale().raw().toBuffer({ resolveWithObject: true });
    let [x0, y0, x1, y1] = [info.width, info.height, -1, -1];
    for (let y = 0; y < info.height; y++)
      for (let x = 0; x < info.width; x++)
        if (data[y * info.width + x] > 128)
          [x0, y0, x1, y1] = [Math.min(x0, x), Math.min(y0, y), Math.max(x1, x), Math.max(y1, y)];
    const seen = {
      x: x0 / info.width,
      y: y0 / info.height,
      w: (x1 + 1 - x0) / info.width,
      h: (y1 + 1 - y0) / info.height,
    };
    near(uprightBox(stored, o), seen, 2);
  });
});
