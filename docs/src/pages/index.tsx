import Layout from "@theme/Layout";
import Head from "@docusaurus/Head";
import Link from "@docusaurus/Link";
import { usePluginData } from "@docusaurus/useGlobalData";
import {
  ButtonLink,
  CardGrid,
  Hero,
  PartnerCard,
  PlatformButtons,
  ScreenshotFrame,
  Section,
} from "../site-kit/components";
import type { Partner, Shot } from "../site-kit/components";
import type { LatestRelease } from "../plugins/latestRelease";
import { beats, details, faq, trip } from "../data/features";
import partnerApps from "../data/partnerApps.json";
import siteStats from "../data/siteStats.json";
import PhotoWall from "../components/landing/PhotoWall";
import TripStory from "../components/landing/TripStory";
import FilingSection from "../components/landing/FilingSection";
import TreeSection from "../components/landing/TreeSection";
import styles from "../components/landing/landing.module.css";

// Screenshots are 1600 x 1000 (scripts/capture-screenshots.mjs); the scatter is cropped to its card.
const SIZES: Record<string, [number, number]> = { "stats-scatter": [1220, 489], metadata: [900, 785] };
// Through the bundler, so each screenshot's URL carries a hash of its content: a retaken one is
// never served from a cache under the old name.
const img = (name: string, file: string): Shot => {
  const [width, height] = SIZES[name] ?? [1600, 1000];
  return { src: (require(`@site/static/img/${file}.jpg`) as { default: string }).default, width, height };
};
const shots = (name: string) => ({ light: img(name, name), dark: img(name, `${name}-dark`) });

/** The download buttons, straight to each platform's file when the release is known. */
function Downloads() {
  const a = (usePluginData("latest-release") as LatestRelease | null)?.assets ?? {};
  return (
    <PlatformButtons
      links={[
        { platform: "mac", label: "Download for Mac", href: a.macArm?.url ?? "/download" },
        { platform: "windows", label: "Download for Windows", href: a.windows?.url ?? "/download" },
        { platform: "linux", label: "Download for Linux", href: a.linuxAppImage?.url ?? "/download" },
      ]}
    />
  );
}

/** Lets search engines show Lifer as a free app for these systems. */
function appSchema(version: string | undefined) {
  return {
    "@context": "https://schema.org",
    "@type": "SoftwareApplication",
    name: "Lifer Wildlife Archive",
    alternateName: "Lifer",
    description:
      "A free, open-source photo library and life list for wildlife photographers. Photos are sorted by species on your own computer.",
    url: "https://liferwildlife.com/",
    downloadUrl: "https://liferwildlife.com/download",
    image: "https://liferwildlife.com/img/social-card.jpg",
    applicationCategory: "MultimediaApplication",
    operatingSystem: "macOS, Windows, Linux",
    ...(version ? { softwareVersion: version } : {}),
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD" },
  };
}

export default function Home() {
  const partners = partnerApps as Partner[];
  const latest = usePluginData("latest-release") as LatestRelease | null;
  return (
    <Layout
      title="Wildlife photo organizer and life list for Mac, Windows and Linux"
      description="A free, open-source photo library and life list for wildlife and bird photographers. Lifer sorts your photos by species automatically, on your computer or your own server."
    >
      <Head>
        <script type="application/ld+json">{JSON.stringify(appSchema(latest?.version))}</script>
      </Head>
      <Hero
        title="Lifer Wildlife Archive"
        lede="Your wildlife photos, sorted by species: a photo library and life list where every region's checklist fills in from the photos you take."
        actions={
          <div>
            <Downloads />
            <p className={styles.heroNote}>
              Free and open source. Intel Mac and deb on the <Link to="/download">download page</Link>, or{" "}
              <Link to="/self-hosting">run it on your own server</Link>.
            </p>
          </div>
        }
        media={<PhotoWall />}
      />

      <Section
        title="Lifer fits the way you already file your photos"
        muted
        intro="Point Lifer at your existing photos and it leaves every file where it is, reads how you've organized them, and files new photos the same way. Nothing to reorganize."
      >
        <ul className={styles.filingPoints}>
          <li>
            RAWs and edits can follow different rules, like RAWs by date on an external SSD and edits by species on your
            library drive.
          </li>
          <li>Typos, mixed date formats, changed habits and camera dumps are fine. It reads real, messy libraries.</li>
          <li>Rather start fresh? Pick a layout and Lifer keeps it tidy.</li>
          <li>Set up during first launch, while species lists download.</li>
        </ul>
        <FilingSection />
      </Section>

      <Section title={trip.title} intro={trip.intro}>
        <TripStory
          beats={beats}
          shot={shots}
          last={
            <>
              <TreeSection
                fallback={<ScreenshotFrame alt="The Tree of life as a circle" {...shots("tree-circle")} />}
              />
              <p className={styles.collectionNote}>Belize's land animals, with photos from this collection.</p>
            </>
          }
        />
      </Section>

      <Section title="Also in Lifer" muted>
        <ul className={styles.details}>
          {details.map((d) => (
            <li key={d.title}>
              <strong>{d.title}</strong>
              <span>{d.text}</span>
            </li>
          ))}
        </ul>
        {partners.length > 0 && (
          <>
            <h3>Partner apps</h3>
            <CardGrid>
              {partners.map((p) => (
                <PartnerCard key={p.url} partner={p} />
              ))}
            </CardGrid>
          </>
        )}
      </Section>

      <Section title="Questions">
        <div className={styles.faq}>
          {faq.map((q) => (
            <details key={q.q}>
              <summary>{q.q}</summary>
              <p>{q.a}</p>
            </details>
          ))}
          <p className={styles.credits}>
            More in the <Link to="/faq">FAQ</Link>.
          </p>
        </div>
      </Section>

      <Section title="Start your archive" muted>
        <div className={styles.closing}>
          <p>
            Checklists for {siteStats.countries} countries and territories and {siteStats.oceanAreas} ocean areas. Free
            and <Link to="/open-source">open source</Link>, with no account and <Link to="/privacy">no tracking</Link>.
            Your photos stay ordinary files in your own folders.
          </p>
          <p>Mac, Windows or Linux. Or a NAS with Docker or TrueNAS.</p>
          <div className={styles.closingActions}>
            <Downloads />
            <ButtonLink href="/self-hosting" variant="secondary">
              Self-host
            </ButtonLink>
          </div>
        </div>
      </Section>
    </Layout>
  );
}
