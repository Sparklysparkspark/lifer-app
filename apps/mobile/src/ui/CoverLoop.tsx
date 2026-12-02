// A species card's cover loop: muted, playing in the card while it is the one coverLoops picked.
// One shared player, so however long the list, one video decodes at a time.
import { useEffect, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { AppState, StyleSheet, View } from "react-native";
import { VideoView, createVideoPlayer, useVideoPlayer, type VideoPlayer } from "expo-video";
import { useIsFocused } from "@react-navigation/native";
import { useThumb } from "../photos/CachedTile";
import { coverLoops, loopVideoId } from "../media/coverLoops";
import { isSaving } from "../media/expoMedia";
import { useReduceMotion } from "../photos/viewerChrome";
import { Icon } from "./Icon";
import { Tap } from "./Tap";

let shared: VideoPlayer | null = null;
function player(): VideoPlayer {
  if (!shared) {
    shared = createVideoPlayer(null);
    shared.muted = true;
    shared.loop = true;
    // Never interrupts the person's music or podcast.
    shared.audioMixingMode = "mixWithOthers";
  }
  return shared;
}

/** Whether this card's loop plays now; registers the card as having one while `key` is set. */
export function useLoopActive(name: string, key: string | null | undefined): boolean {
  useEffect(() => (key ? coverLoops.register(name) : undefined), [name, key]);
  const active = useSyncExternalStore(coverLoops.subscribe, () => coverLoops.isActive(name));
  return !!key && active;
}

/** Keeps loops off under Reduce Motion, Low Power Mode or Data Saver, and while the list's screen is
 *  covered. Mount once, on that screen. */
export function useCoverLoopsAllowed(): void {
  const reduce = useReduceMotion();
  const focused = useIsFocused();
  const still = reduce || !focused;
  useEffect(() => {
    let alive = true;
    const check = () =>
      void isSaving().then(
        (saving) => alive && coverLoops.setAllowed(!still && !saving && AppState.currentState === "active"),
      );
    check();
    const sub = AppState.addEventListener("change", check);
    // Low Power Mode can come on while the screen is open.
    const timer = setInterval(check, 60_000);
    return () => {
      alive = false;
      sub.remove();
      clearInterval(timer);
      coverLoops.setAllowed(false);
    };
  }, [still]);
}

/** The loop over the card's poster, once its file is on the phone (fetched like a thumbnail). */
export function CoverLoopView({ loopKey }: { loopKey: string }) {
  const uri = useThumb(loopVideoId(loopKey));
  useEffect(() => {
    if (!uri) return;
    const p = player();
    let alive = true;
    void p
      .replaceAsync({ uri })
      .then(() => alive && p.play())
      .catch(() => undefined);
    return () => {
      alive = false;
      p.pause();
    };
  }, [uri]);
  if (!uri) return null;
  return (
    <VideoView
      player={player()}
      style={StyleSheet.absoluteFill}
      contentFit="cover"
      nativeControls={false}
      allowsPictureInPicture={false}
      accessible={false}
      importantForAccessibility="no-hide-descendants"
    />
  );
}

// The loop with its sound, over the species page's cover; its own player, made on the tap.
function SoundLoop({ uri }: { uri: string }) {
  const p = useVideoPlayer({ uri }, (pl) => {
    pl.loop = true;
    pl.play();
  });
  return <VideoView player={p} style={StyleSheet.absoluteFill} contentFit="contain" nativeControls={false} />;
}

/** The species page's speaker button for a cover that kept its sound: sound only after a tap. */
export function CoverSoundButton({ loopKey }: { loopKey: string }) {
  const { t } = useTranslation();
  const [on, setOn] = useState(false);
  const uri = useThumb(on ? loopVideoId(loopKey) : null);
  return (
    <>
      {on && uri ? <SoundLoop uri={uri} /> : null}
      <Tap
        label={on ? t("species.stopSound") : t("species.playSound")}
        selected={on}
        onPress={() => setOn((v) => !v)}
        style={{ position: "absolute", left: 12, bottom: 12 }}
      >
        <View
          style={{
            width: 44,
            height: 44,
            borderRadius: 22,
            // design-token: a scrim over the photo, dark in every appearance.
            backgroundColor: "rgba(0,0,0,0.6)",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Icon name={on ? "sound" : "soundOff"} size={20} color="#fff" />
        </View>
      </Tap>
    </>
  );
}
