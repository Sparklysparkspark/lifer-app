// Development only: the parity report for the fixture, run on open (dev/parity.ts).
import { useEffect, useState } from "react";
import { ScrollView, Text } from "react-native";
import type { RootParams } from "../navigation/types";
import { useTheme } from "../theme/useTheme";
import { runParity, type ParityReport } from "./parity";

export function ParityScreen({ route }: { route: { params: RootParams["DevParity"] } }) {
  const { colors } = useTheme();
  const [report, setReport] = useState<ParityReport | null>(null);
  useEffect(() => void runParity(route.params).then(setReport), [route.params]);
  const line = (s: string) => (
    <Text key={s} style={{ color: colors.ink, fontSize: 12, fontFamily: "Menlo" }}>
      {s}
    </Text>
  );
  return (
    <ScrollView contentContainerStyle={{ padding: 16, gap: 2 }}>
      {!report
        ? line("Running the parity fixture...")
        : [
            line(
              `space ${report.space}: ${report.rows.length} photos, load ${report.loadMs} ms, median ${report.medianMs} ms`,
            ),
            line(
              `min cosine ${report.minCosine.toFixed(4)}, below 0.99: ${report.belowTarget}, same top 5: ${report.top5Matches}`,
            ),
            report.rankBench
              ? line(
                  `ranking ${report.rankBench.species} species (${report.rankBench.vectors} vectors): ${report.rankBench.ms} ms, dots ${report.rankBench.dotsMs} ms (Hermes ${report.rankBench.hermesDotsMs} ms), identical ${report.rankBench.identical}`,
                )
              : null,
            report.error ? line(report.error) : null,
            ...report.rows.map((r) =>
              line(
                `${r.sameTop5 ? "  " : r.sameTop1 ? "~ " : "x "}${r.crop.toFixed(4)} ${r.whole.toFixed(4)} ${r.ms}ms ${r.photo}`,
              ),
            ),
          ]}
    </ScrollView>
  );
}
