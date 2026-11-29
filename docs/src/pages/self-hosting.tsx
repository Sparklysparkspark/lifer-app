import Layout from "@theme/Layout";
import Link from "@docusaurus/Link";
import CodeBlock from "@theme/CodeBlock";
import { Callout, Hero, ScreenshotFrame, Section } from "../site-kit/components";
import { composeFile, upCommand } from "../data/selfHostingCommands";

export default function SelfHosting() {
  return (
    <Layout
      title="Self-hosting"
      description="Run Lifer on a NAS or home server with Docker, and use it from any browser."
    >
      <Hero
        title="Run Lifer on your own server"
        lede="Keep your archive on a NAS or an always-on computer and open it from any device on your network."
        media={
          <ScreenshotFrame
            alt="Lifer's Collection in a web browser, served from a home server"
            light={{ src: "/img/server-collection.jpg", width: 1600, height: 1000 }}
            dark={{ src: "/img/server-collection-dark.jpg", width: 1600, height: 1000 }}
            priority
          />
        }
      />
      <Section title="Desktop or server?">
        <table>
          <thead>
            <tr>
              <th>Desktop app</th>
              <th>Server</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>One computer, nothing to set up.</td>
              <td>One home for the archive, reached from any device.</td>
            </tr>
            <tr>
              <td>Runs when you open it.</td>
              <td>Always on, so imports keep going.</td>
            </tr>
            <tr>
              <td>
                <Link to="/download">Download the app</Link> for Mac, Windows or Linux.
              </td>
              <td>Docker, on Linux, a NAS or TrueNAS.</td>
            </tr>
          </tbody>
        </table>
      </Section>
      <Section title="Install with Docker" muted>
        <ol>
          <li>
            Pick the folder for your wildlife photos: make a new one, or use the one you already keep them in. Lifer
            files new imports into it by species, and <strong>Settings &gt; Library &gt; Import a library</strong>{" "}
            brings in what's already there.
          </li>
          <li>
            Save this as <code>docker-compose.yml</code> in a folder of its own, with{" "}
            <code>&lt;your-photos-folder&gt;</code> replaced by that folder's path, in both places:
            <CodeBlock language="yaml" title="docker-compose.yml">
              {composeFile}
            </CodeBlock>
          </li>
          <li>
            Start Lifer from that folder:
            <CodeBlock language="bash">{upCommand}</CodeBlock>
          </li>
          <li>
            Open <code>http://&lt;server-ip&gt;:4000</code> in a browser and make your account. The first person to open
            it gets the account, so do this right away.
          </li>
        </ol>
        <p>
          Your server needs Docker with Docker Compose. The <Link to="/install/docker">Docker guide</Link> covers
          settings, file ownership and updates.
        </p>
      </Section>
      <Section title="TrueNAS and other NAS apps">
        <p>
          On TrueNAS, paste the same compose file into a custom app. Portainer, Synology Container Manager and Unraid
          work the same way, with no terminal needed.
        </p>
      </Section>
      <Section title="Next steps" muted>
        <ul>
          <li>
            <Link to="/install/reverse-proxy">Reverse proxy</Link>, to reach Lifer with a web address and HTTPS.
          </li>
          <li>
            <Link to="/install/hardware-acceleration">GPU acceleration</Link>, for faster species recognition.
          </li>
          <li>
            <Link to="/install/backup-restore">Backup and restore</Link>.
          </li>
          <li>
            <Link to="/install/connect-desktop-to-server">Connect the desktop app to your server</Link>.
          </li>
        </ul>
        <Callout>
          On your phone, open the server's address in the browser. A phone app is <Link to="/roadmap">on the way</Link>.
        </Callout>
      </Section>
    </Layout>
  );
}
