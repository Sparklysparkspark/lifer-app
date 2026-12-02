// The native photo grid (modules/photo-grid): its props, events and methods, the same on every platform that has it.
import { requireNativeView } from "expo";
import { requireOptionalNativeModule } from "expo-modules-core";
import type { Ref } from "react";
import { Platform, type ViewProps } from "react-native";
import type { GridItems, GridLayoutData } from "./gridData";

type Event<T> = (e: { nativeEvent: T }) => void;

export interface NativeGridStyle {
  canvas: number | null;
  placeholder: number | null;
  ink: number | null;
  muted: number | null;
  titleSize: number;
  placeSize: number;
  padding: number;
}

export interface NativeGridProps extends ViewProps {
  ref?: Ref<NativeGridHandle>;
  columns: number;
  aspect: boolean;
  ladder: number[];
  denseFrom: number;
  insetTop: number;
  insetBottom: number;
  automaticInsets: boolean;
  headerHeight: number;
  pinchEnabled: boolean;
  refreshEnabled: boolean;
  refreshing: boolean;
  gridStyle: NativeGridStyle;
  onTap: Event<{ index: number }>;
  onVisible: Event<{ first: number; last: number }>;
  onGridScroll: Event<{ y: number; max: number; viewport: number }>;
  onColumns: Event<{ columns: number }>;
  onThumbs: Event<{ need: number[]; drop: number[] }>;
  onRefresh: Event<object>;
}

export interface NativeGridHandle {
  setItems(items: GridItems): Promise<void>;
  setLayout(layout: GridLayoutData): Promise<void>;
  thumbsReady(indices: number[]): Promise<void>;
  scrollTo(y: number, animated: boolean): Promise<void>;
  setHidden(index: number): Promise<void>;
  focus(index: number): Promise<void>;
}

const available = Platform.OS === "ios" && !!requireOptionalNativeModule("PhotoGrid");

/** Whether this build has the native grid. Android keeps the React grid until its native side exists. */
export const nativeGridAvailable = (): boolean => available;

export const NativeGridView = available ? requireNativeView<NativeGridProps>("PhotoGrid") : () => null;
