import { useNavigation } from "@react-navigation/native";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";

export type TabName = "Collection" | "Gallery" | "Albums" | "Identify";

export type RootParams = {
  Tabs: { screen?: TabName } | undefined;
  Species: { scientificName: string };
  Trip: { id: string };
  Viewer: { ids: string[]; index: number };
  Photos: {
    title: string;
    scope: { kind: "album"; id: string } | { kind: "trip"; id: string };
  };
  Stats: undefined;
  Regions: undefined;
  Settings: undefined;
  /** Settings, Showcase: the photo size or which photos it keeps. */
  ShowcaseChoice: { choice: "size" | "scope" };
  Connect: undefined;
  Welcome: undefined;
  // Sheets, presented as native form sheets over whatever is open.
  YourLifer: undefined;
  RegionPicker: { at?: string } | undefined;
  /** The one Filters sheet, for the Collection, the Gallery, or photos in an album or trip. */
  Filters: { scope: "collection" | "gallery" | "photos" };
  StartTrip: undefined;
  Targets: undefined;
  PhotoInfo: { photoId: string };
  ShareSensitive: { photoId: string };
  IdentifyResult: { photoUri: string | null; scientificName?: string };
  /** Your photo above a species' reference photos. `confirm` (from Identify) names the species; from the viewer it only compares. */
  Compare: {
    photo: { uri: string } | { photoId: string };
    options: { scientificName: string; percent?: number }[];
    selected: string;
    confirm: boolean;
  };
  AddRegion: undefined;
  /** Development only (dev/ParityScreen.tsx). */
  DevParity: { fixtureDir: string; encoder: string; detector: string; space?: "id" | "clip"; benchSpecies?: number };
};

export const useNav = () => useNavigation<NativeStackNavigationProp<RootParams>>();
