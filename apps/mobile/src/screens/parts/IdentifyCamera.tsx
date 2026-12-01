// The live camera Identify opens on, as in the Camera app: shutter in the middle, the library beside it,
// search on the other side. Pinch zooms; on multi-lens iPhones the zoom moves onto the telephoto itself.
import { useEffect, useRef, useState } from "react";
import { AppState, Linking, StyleSheet, Text, View } from "react-native";
import { CameraView, useCameraPermissions } from "expo-camera";
import { useIsFocused } from "@react-navigation/native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import { useTranslation } from "react-i18next";
import { BACKDROP, ON_BACKDROP, spacing, type } from "../../theme/theme";
import { Button, InlineError, RoundButton, Tap } from "../../ui";

const clamp = (z: number) => Math.min(1, Math.max(0, z));

export function IdentifyCamera({
  onShot,
  onFail,
  onLibrary,
  onSearch,
  note,
  error,
  bottom,
}: {
  onShot: (uri: string, exif: Record<string, unknown> | null) => void;
  onFail: () => void;
  onLibrary: () => void;
  onSearch: () => void;
  /** The computer has a note on a recent check: a mark on the search button, which leads to it. */
  note: boolean;
  error: string | null;
  /** Space the tab bar takes at the foot. */
  bottom: number;
}) {
  const { t } = useTranslation();
  const focused = useIsFocused();
  const [front, setFront] = useState(AppState.currentState !== "background");
  const [permission, ask] = useCameraPermissions();
  const [broken, setBroken] = useState(false);
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(0);
  const start = useRef(0);
  const camera = useRef<CameraView>(null);

  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => setFront(s === "active"));
    return () => sub.remove();
  }, []);
  // The first open asks; after that a refusal is explained, never asked again on its own.
  useEffect(() => {
    if (focused && permission?.status === "undetermined") void ask();
  }, [focused, permission?.status, ask]);

  // Only on screen and in front: leaving the tab or the app unmounts the camera, which stops the session.
  const live = focused && front && !!permission?.granted && !broken;

  async function shoot() {
    if (!camera.current || busy) return;
    setBusy(true);
    try {
      // Full quality with EXIF, as the picker path reads it.
      const p = await camera.current.takePictureAsync({ quality: 1, exif: true });
      if (p) onShot(p.uri, p.exif ?? null);
    } catch {
      onFail();
    } finally {
      setBusy(false);
    }
  }

  const pinch = Gesture.Pinch()
    .runOnJS(true)
    .onStart(() => (start.current = zoom))
    // Camera zoom is logarithmic, so a 2x pinch reads as about 2x.
    .onUpdate((e) => setZoom(clamp(start.current + Math.log(e.scale) / 4)));

  const message = (text: string, action?: { label: string; onPress: () => void }) => (
    <View style={{ flex: 1, justifyContent: "center", paddingHorizontal: spacing.page * 2, gap: spacing.item }}>
      <Text style={{ color: ON_BACKDROP, fontSize: type.body.size, textAlign: "center" }}>{text}</Text>
      {action ? <Button label={action.label} onPress={action.onPress} /> : null}
    </View>
  );

  return (
    <View style={{ flex: 1, backgroundColor: BACKDROP }}>
      {live ? (
        <GestureDetector gesture={pinch}>
          <View
            accessible
            accessibilityLabel={t("identify.preview")}
            accessibilityRole="adjustable"
            accessibilityValue={{ text: t("identify.zoom", { percent: Math.round(zoom * 100) }) }}
            accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
            onAccessibilityAction={(e) =>
              setZoom(clamp(zoom + (e.nativeEvent.actionName === "increment" ? 0.1 : -0.1)))
            }
            nativeID="identify-preview"
            style={StyleSheet.absoluteFill}
          >
            <CameraView
              ref={camera}
              style={{ flex: 1 }}
              facing="back"
              zoom={zoom}
              onMountError={() => setBroken(true)}
            />
          </View>
        </GestureDetector>
      ) : broken ? (
        message(t("identify.cameraFailed"))
      ) : permission && !permission.granted ? (
        permission.canAskAgain ? (
          message(t("identify.cameraWhy"), { label: t("pair.allowCamera"), onPress: () => void ask() })
        ) : (
          message(t("identify.cameraDenied"), {
            label: t("pair.openSettings"),
            onPress: () => void Linking.openSettings(),
          })
        )
      ) : null}
      <View
        pointerEvents="box-none"
        style={{ position: "absolute", left: 0, right: 0, bottom: bottom + 20, gap: spacing.item }}
      >
        {error ? (
          <View style={{ paddingHorizontal: spacing.gutter }}>
            <InlineError message={error} />
          </View>
        ) : null}
        <View
          experimental_accessibilityOrder={[
            "identify-shutter",
            "identify-library",
            "identify-search",
            "identify-preview",
          ]}
          style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-evenly" }}
        >
          <View nativeID="identify-library">
            <RoundButton onPhoto size={52} icon="choosePhoto" label={t("identify.choose")} onPress={onLibrary} />
          </View>
          <View nativeID="identify-shutter">
            <Tap label={t("identify.take")} onPress={() => void shoot()} disabled={!live || busy}>
              <View
                style={{
                  width: 78,
                  height: 78,
                  borderRadius: 39,
                  borderWidth: 4,
                  borderColor: ON_BACKDROP,
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <View style={{ width: 62, height: 62, borderRadius: 31, backgroundColor: ON_BACKDROP }} />
              </View>
            </Tap>
          </View>
          <View nativeID="identify-search">
            <RoundButton
              onPhoto
              size={52}
              icon="search"
              label={t(note ? "identify.searchNote" : "identify.search")}
              onPress={onSearch}
              badge={note ? "1" : undefined}
            />
          </View>
        </View>
      </View>
    </View>
  );
}
