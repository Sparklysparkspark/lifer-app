import useBaseUrl from "@docusaurus/useBaseUrl";
// Hand-picked squares cut from the collector's edited photos: files in static/img/wall/.
import picks from "../../data/heroPhotos.json";
import styles from "./landing.module.css";

/** A grid of species photos from the collection. */
export default function PhotoWall() {
  const base = useBaseUrl("/img/wall/");
  return (
    <ul className={styles.wall} aria-label="Species from the collection">
      {picks.map((s) => (
        <li key={s.file}>
          <img src={`${base}${s.file}.jpg`} alt={s.name} title={s.name} width={240} height={240} />
        </li>
      ))}
    </ul>
  );
}
