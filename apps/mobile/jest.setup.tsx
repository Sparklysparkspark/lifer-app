// Native modules the screens touch, replaced with plain stand-ins; navigation is a recording stub.
jest.mock("expo-image", () => {
  // The host component name tests look for, plus the cache calls the grid and boot make.
  const Image = Object.assign(
    (props: object) => jest.requireActual<typeof import("react")>("react").createElement("Image", props),
    {
      prefetch: jest.fn(async () => true),
      configureCache: jest.fn(),
    },
  );
  return { Image };
});
jest.mock("expo-video", () => ({
  VideoView: "VideoView",
  useVideoPlayer: () => ({ play: () => {}, pause: () => {} }),
  createVideoPlayer: () => ({ play: () => {}, pause: () => {}, replaceAsync: async () => undefined }),
}));
jest.mock("expo-status-bar", () => ({ StatusBar: "StatusBar" }));
jest.mock("expo-screen-orientation", () => ({
  lockAsync: jest.fn(async () => undefined),
  unlockAsync: jest.fn(async () => undefined),
  OrientationLock: { PORTRAIT_UP: 1 },
}));
jest.mock("expo-haptics", () => ({
  notificationAsync: jest.fn(async () => undefined),
  selectionAsync: jest.fn(async () => undefined),
  NotificationFeedbackType: { Success: "success" },
  impactAsync: jest.fn(async () => undefined),
  ImpactFeedbackStyle: { Light: "light" },
}));
jest.mock("expo-symbols", () => ({
  SymbolView: "SymbolView",
  unstable_getMaterialSymbolSourceAsync: jest.fn(async () => null),
}));
type MockAction = { id: string; title: string; subactions?: MockAction[] };
// The native menu as plain buttons, one per action, so tests press entries by name.
// Native sliders: a plain view in tests; the row itself is adjustable for VoiceOver and tests.
jest.mock("@expo/ui/swift-ui", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { Host: View, Slider: () => null };
});
jest.mock("@expo/ui/jetpack-compose", () => {
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  return { Host: View, Slider: () => null };
});
jest.mock("@expo/ui/community/menu", () => {
  const { Text, View } = jest.requireActual<typeof import("react-native")>("react-native");
  const flat = (as: MockAction[]): MockAction[] => as.flatMap((a) => (a.subactions ? flat(a.subactions) : [a]));
  return {
    MenuView: ({
      actions,
      onPressAction,
      children,
    }: {
      actions: MockAction[];
      onPressAction: (e: { nativeEvent: { event: string } }) => void;
      children: import("react").ReactNode;
    }) => (
      <View>
        {children}
        {flat(actions).map((a) => (
          <Text key={a.id} accessibilityRole="menuitem" onPress={() => onPressAction({ nativeEvent: { event: a.id } })}>
            {a.title}
          </Text>
        ))}
      </View>
    ),
  };
});
jest.mock("expo-glass-effect", () => ({ GlassView: "GlassView", isLiquidGlassAvailable: () => false }));
jest.mock("@react-native-segmented-control/segmented-control", () => ({
  __esModule: true,
  default: "SegmentedControl",
}));
jest.mock("react-native-gesture-handler", () => {
  const chain: Record<string, unknown> = new Proxy({}, { get: (_t, k) => (k === "then" ? undefined : () => chain) });
  return {
    Gesture: {
      Pinch: () => chain,
      Pan: () => chain,
      Tap: () => chain,
      Simultaneous: () => chain,
      Exclusive: () => chain,
    },
    GestureDetector: ({ children }: { children: unknown }) => children,
    usePanGesture: () => ({}),
    usePinchGesture: jest.fn(() => ({})),
    GestureHandlerRootView: ({ children }: { children: unknown }) => children,
  };
});
jest.mock("@shopify/flash-list", () => {
  const { FlatList } = jest.requireActual<typeof import("react-native")>("react-native");
  return { FlashList: FlatList };
});
jest.mock("@react-navigation/native", () => ({
  ...jest.requireActual<object>("@react-navigation/native"),
  useIsFocused: () => true,
  useFocusEffect: (effect: () => void | (() => void)) =>
    jest.requireActual<typeof import("react")>("react").useEffect(effect, [effect]),
}));
jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3 },
  getForegroundPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: true })),
  requestForegroundPermissionsAsync: jest.fn(async () => ({ granted: false, canAskAgain: false })),
  getLastKnownPositionAsync: jest.fn(async () => null),
  getCurrentPositionAsync: jest.fn(async () => ({ coords: { latitude: 52.5, longitude: 1.0 } })),
}));
jest.mock("expo-image-picker", () => ({
  UIImagePickerPreferredAssetRepresentationMode: { Current: "current" },
  launchImageLibraryAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
  launchCameraAsync: jest.fn(async () => ({ canceled: true, assets: [] })),
}));
// A camera that is allowed and takes a photo on request; tests change the permission or the shot per case.
jest.mock("expo-camera", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const takePictureAsync = jest.fn(async () => ({ uri: "file:///shot.jpg", exif: null }));
  const CameraView = ({ ref, ...props }: { ref?: import("react").Ref<unknown> }) => {
    React.useImperativeHandle(ref, () => ({ takePictureAsync }));
    return React.createElement("CameraView", props);
  };
  return {
    CameraView,
    useCameraPermissions: jest.fn(() => [{ granted: true, status: "granted", canAskAgain: true }, jest.fn()]),
    __takePictureAsync: takePictureAsync,
  };
});
jest.mock("expo-sharing", () => ({
  isAvailableAsync: jest.fn(async () => true),
  shareAsync: jest.fn(async () => undefined),
}));
jest.mock("expo-modules-core", () => ({ requireNativeModule: () => ({}) }));
jest.mock("expo-file-system", () => ({ File: class {}, Directory: class {}, Paths: {} }));
// The native photo grid stands in as a plain view holding its props, with its methods as mocks; screens use the
// React grid unless a test turns the native one on (nativeGridAvailable).
jest.mock("./src/photos/nativeGridView", () => {
  const React = jest.requireActual<typeof import("react")>("react");
  const { View } = jest.requireActual<typeof import("react-native")>("react-native");
  const nativeGridHandle = {
    setItems: jest.fn(async () => undefined),
    setLayout: jest.fn(async () => undefined),
    thumbsReady: jest.fn(async () => undefined),
    scrollTo: jest.fn(async () => undefined),
    setHidden: jest.fn(async () => undefined),
    focus: jest.fn(async () => undefined),
  };
  const NativeGridView = ({ ref, ...props }: { ref?: import("react").Ref<unknown> }) => {
    React.useImperativeHandle(ref, () => nativeGridHandle);
    return <View testID="native-photo-grid" {...props} />;
  };
  return { nativeGridAvailable: jest.fn(() => false), NativeGridView, nativeGridHandle };
});
jest.mock("./src/navigation/types", () => {
  const nav = { navigate: jest.fn(), goBack: jest.fn(), canGoBack: jest.fn(() => false), setOptions: jest.fn() };
  return { useNav: () => nav, __nav: nav };
});
