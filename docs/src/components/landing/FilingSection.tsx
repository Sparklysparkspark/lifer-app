import styles from "./landing.module.css";

// A deliberately messy library: mixed date formats, a typo, a camera dump, a habit that changed.
const RAW_TREE = ["External SSD", "  2019-03-14", "  20190322", "  2021_08_02 Kruger", "  DCIM", "    100CANON"];
const EDIT_TREE = [
  "Pictures",
  "  Wildlife",
  "    Birds",
  "      Barn Owl",
  "      Greater Flamingo",
  "      Bald Eagel",
  "    Mammals",
  "      Leopard",
];

function Tree({ label, lines }: { label: string; lines: string[] }) {
  return (
    <div className={styles.fileTree}>
      <p className={styles.fileLabel}>{label}</p>
      <pre aria-label={`${label} folders`}>{lines.join("\n")}</pre>
    </div>
  );
}

/** The existing-structure promise: a messy folder tree beside Lifer's plain-words reading of it. */
export default function FilingSection() {
  return (
    <div className={styles.filing}>
      <div className={styles.filingTrees}>
        <Tree label="RAWs" lines={RAW_TREE} />
        <Tree label="Edits" lines={EDIT_TREE} />
      </div>
      <div className={styles.filingReading}>
        <p className={styles.fileLabel}>What Lifer found</p>
        <p className={styles.readingMain}>
          Looks like you file RAWs by date on <strong>External SSD</strong>, and edits by group and species in{" "}
          <strong>Pictures › Wildlife</strong>.
        </p>
        <p className={styles.readingNote}>
          Dates in three formats, one misspelled species, and a camera dump, all read.
        </p>
        <div className={styles.readingActions}>
          <span className={styles.readingPrimary}>Keep my structure</span>
          <span className={styles.readingSecondary}>Adjust</span>
          <span className={styles.readingSecondary}>Use a Lifer layout instead</span>
        </div>
      </div>
    </div>
  );
}
