// Setup page logic. Kept out of picker.html so the CSP needs no inline scripts.
// Beaver shares this page; lib.rs sets window.__LIFER_APP__ before any page script runs.
const BEAVER = window.__LIFER_APP__ === "beaver";
const named = (text) => (BEAVER ? text.replaceAll("Lifer", "Beaver") : text);
if (BEAVER) {
  document.title = named(document.title);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) walker.currentNode.nodeValue = named(walker.currentNode.nodeValue);
  for (const el of document.querySelectorAll("[aria-label]"))
    el.setAttribute("aria-label", named(el.getAttribute("aria-label")));
  // Lifer's welcome is about wildlife; Beaver asks what you photograph after setup.
  document.querySelector("#step-welcome .lead").textContent =
    "Your photos, filed the way you like and easy to find again.";
  document.querySelector("#step-welcome .note").hidden = true;
  document.querySelector("#step-welcome source").srcset = "app-icon-beaver-dark.png";
  document.querySelector("#step-welcome img").src = "app-icon-beaver.png";
}
const localButton = document.getElementById("use-local");
const bringOverButton = document.getElementById("bring-over");
const statusEl = document.getElementById("status");
const errorEl = document.getElementById("error");
const serverErrorEl = document.getElementById("server-error");
const STEPS = ["welcome", "choose", "server"];
// "On this Mac" only on a Mac (lib.rs sets the platform before any page script runs).
if (window.__LIFER_PLATFORM__ !== "darwin") document.getElementById("local-title").textContent = "On this computer";

// One step on screen at a time; Back always returns to the step before.
function showStep(name) {
  for (const step of STEPS) document.getElementById(`step-${step}`).hidden = step !== name;
  errorEl.hidden = true;
  serverErrorEl.hidden = true;
  const heading = document.querySelector(`#step-${name} h1`);
  if (heading) {
    heading.tabIndex = -1;
    heading.focus();
  }
}
document.getElementById("welcome-continue").addEventListener("click", () => showStep("choose"));
// Back from onboarding lands on the choice, not the welcome (commands.rs return_to_setup).
// A library that failed to open at launch lands there too, with why (lib.rs setup_error_url).
const startupError = new URLSearchParams(location.hash.slice(1)).get("error");
if (location.hash === "#choose" || startupError) showStep("choose");
for (const back of document.querySelectorAll("[data-back]")) {
  back.addEventListener("click", () => {
    // Back during a bring-over stops it and removes its copy.
    if (bringing) stopBringOver(true);
    showStep(back.dataset.back);
  });
}
const httpWarningEl = document.getElementById("http-warning");

function showError(message, el = errorEl) {
  el.textContent = message;
  el.hidden = false;
}

// api.rs NEWER_LIBRARY: a newer Lifer already updated this library, so updating is the way in.
const NEWER_LIBRARY = "newer-library";
const updateActions = document.getElementById("update-actions");
function showLibraryError(error) {
  const newer = error === NEWER_LIBRARY;
  updateActions.hidden = !newer;
  showError(
    newer ? named("Your library was last opened by a newer version of Lifer. Update Lifer to open it.") : error,
  );
}
document.getElementById("update-lifer").addEventListener("click", async () => {
  updateActions.hidden = true;
  setBusy(named("Downloading the latest Lifer…"));
  // Success restarts the app, so a reply is always a failure.
  const failure = await window.__TAURI__.core.invoke("update_lifer");
  clearBusy();
  showError(failure);
});

function setBusy(message) {
  statusEl.textContent = message;
  statusEl.hidden = false;
  localButton.disabled = true;
  bringOverButton.disabled = true;
  openOtherButton.disabled = true;
  document.getElementById("show-server-form").disabled = true;
}
function clearBusy() {
  statusEl.hidden = true;
  document.getElementById("setup-progress").hidden = true;
  localButton.disabled = false;
  bringOverButton.disabled = bringOverBlocked;
  openOtherButton.disabled = false;
  document.getElementById("show-server-form").disabled = false;
}

// First setup's progress, sent by the app (pg_upgrade.rs report_setup) while it creates
// and migrates the database. The API loads the species catalog afterwards, in the background.
window.__liferSetupProgress = (step, fraction) => {
  statusEl.textContent = step;
  statusEl.hidden = false;
  const percent = Math.round(Math.min(Math.max(fraction, 0), 1) * 100);
  document.getElementById("setup-fill").style.width = `${percent}%`;
  document.getElementById("setup-bar").setAttribute("aria-valuenow", String(percent));
  document.getElementById("setup-progress").hidden = false;
};

localButton.addEventListener("click", async () => {
  setBusy(named("Setting up Lifer…"));
  const result = await window.liferSetup.choose({ mode: "local" });
  // Success navigates away, so reaching here means it failed.
  clearBusy();
  if (result && result.error) showLibraryError(result.error);
});
if (startupError) showLibraryError(startupError);

// Beaver: Lifer's library on this computer comes first. The job runs in the app (bring_over.rs);
// its progress arrives through __liferSetupProgress, and the switch opens the library here.
const BLOCKED = {
  updating: "Open Lifer once to finish its update, then open Beaver again.",
  moving: "Open Lifer once to finish moving its library, then open Beaver again.",
  newer: "This library needs a newer Beaver. Update Beaver first.",
  "older-database": "Update Lifer and open it once, then open Beaver again.",
  "no-room": "There isn't enough free space to copy it. Free some up, then open Beaver again.",
};
// Blocks that end once Lifer opens its library.
const OPEN_OTHER = new Set(["updating", "moving", "older-database"]);
const openOtherButton = document.getElementById("open-other");
let bringOverBlocked = false;
let bringing = false;
let bringPoll = null;
const invoke = (cmd, args) => window.__TAURI__.core.invoke(cmd, args);
function stopBringOver(cancel) {
  bringing = false;
  clearInterval(bringPoll);
  if (cancel) invoke("bring_over_cancel").catch(() => {});
  for (const back of document.querySelectorAll("#step-choose [data-back]")) back.hidden = false;
  clearBusy();
}
if (BEAVER) {
  invoke("bring_over_find")
    .then((found) => {
      if (!found) return;
      document.getElementById("bring-over-title").textContent = "Bring my Lifer library over";
      document.getElementById("bring-over-folder").textContent = found.libraryFolder || "";
      document.getElementById("bring-over-folder").hidden = !found.libraryFolder;
      bringOverBlocked = !!found.blocked;
      document.getElementById("bring-over-note").textContent = found.blocked
        ? BLOCKED[found.blocked] || BLOCKED["no-room"]
        : "Your photos stay where they are.";
      bringOverButton.disabled = bringOverBlocked || localButton.disabled;
      bringOverButton.hidden = false;
      // Set here, not in the markup, which Beaver's renaming would turn into "Open Beaver".
      openOtherButton.textContent = "Open Lifer";
      openOtherButton.hidden = !OPEN_OTHER.has(found.blocked);
    })
    .catch(() => {});
}
bringOverButton.addEventListener("click", async () => {
  setBusy("Copying your Lifer library…");
  bringing = true;
  try {
    await invoke("bring_over_start");
  } catch (err) {
    stopBringOver(false);
    showError(typeof err === "string" ? err : "Couldn't bring your Lifer library over. Try again.");
    return;
  }
  bringPoll = setInterval(async () => {
    let status;
    try {
      status = await invoke("bring_over_status");
    } catch {
      return;
    }
    if (!bringing) return;
    // Back stays until the switch starts; from there it only goes forward.
    if (status.phase === "switching" || status.phase === "done")
      for (const back of document.querySelectorAll("#step-choose [data-back]")) back.hidden = true;
    if (status.phase === "failed") {
      stopBringOver(false);
      showError(status.error || "Couldn't bring your Lifer library over. Try again.");
    }
  }, 1000);
});
// Opens Lifer and quits Beaver, since only one of the two runs at a time.
openOtherButton.addEventListener("click", () =>
  invoke("bring_over_open_other").catch((err) =>
    showError(typeof err === "string" ? err : "Open Lifer from your applications."),
  ),
);
document.getElementById("show-server-form").addEventListener("click", () => {
  showStep("server");
  serverUrlInput.focus();
});

const ipSwitchingCheckbox = document.getElementById("ip-switching");
const externalField = document.getElementById("external-field");
const serverUrlLabel = document.getElementById("server-url-label");
const serverUrlInput = document.getElementById("server-url");
const externalUrlInput = document.getElementById("external-url");
ipSwitchingCheckbox.addEventListener("change", () => {
  const on = ipSwitchingCheckbox.checked;
  externalField.classList.toggle("open", on);
  serverUrlLabel.textContent = on ? "Local address (home network)" : "Server address";
  serverUrlInput.placeholder = on ? "192.168.1.50:4000" : "https://lifer.example.com";
  updateHttpWarning();
});

function normalizeUrl(raw) {
  // A LAN address is often typed as a bare host:port, so default it to http.
  if (!raw) return null;
  return /^https?:\/\//.test(raw) ? raw : `http://${raw}`;
}

// Loopback, RFC 1918, link-local, CGNAT/Tailscale, IPv6 ULA/link-local, and LAN-only names.
function isPrivateHost(hostname) {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || (!host.includes(".") && !host.includes(":"))) return true;
  if (/\.(local|lan|home\.arpa|internal|localhost)$/.test(host)) return true;
  const v4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return (
      a === 127 ||
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 169 && b === 254) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  if (host.includes(":")) return host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host);
  return false;
}

// Plain http to a public address sends your password and photos unencrypted.
function insecureAddresses() {
  const raws = [serverUrlInput.value.trim()];
  if (ipSwitchingCheckbox.checked) raws.push(externalUrlInput.value.trim());
  return raws.filter((raw) => {
    if (!raw) return false;
    try {
      const url = new URL(ipSwitchingCheckbox.checked ? normalizeUrl(raw) : raw);
      return url.protocol === "http:" && !isPrivateHost(url.hostname);
    } catch {
      return false;
    }
  });
}

function updateHttpWarning() {
  const insecure = insecureAddresses();
  httpWarningEl.hidden = insecure.length === 0;
  httpWarningEl.textContent = insecure.length
    ? `${insecure.join(", ")} uses plain http on a public network, so your password and photos travel unencrypted. Use https:// if your server supports it.`
    : "";
}
serverUrlInput.addEventListener("input", updateHttpWarning);
externalUrlInput.addEventListener("input", updateHttpWarning);

document.getElementById("connect").addEventListener("click", async () => {
  serverErrorEl.hidden = true;
  const rawServerUrl = serverUrlInput.value.trim();
  if (!rawServerUrl) {
    showError(
      ipSwitchingCheckbox.checked ? "Enter your local address." : "Enter a full URL, starting with http:// or https://",
      serverErrorEl,
    );
    return;
  }

  let payload;
  if (ipSwitchingCheckbox.checked) {
    const rawExternalUrl = externalUrlInput.value.trim();
    if (!rawExternalUrl) {
      showError("Enter your external address too, or turn off Automatic URL Switching.", serverErrorEl);
      return;
    }
    const networkName = document.getElementById("local-network-name").value.trim();
    payload = {
      mode: "remote",
      localUrl: normalizeUrl(rawServerUrl),
      localNetworkName: networkName || undefined,
      externalUrls: [normalizeUrl(rawExternalUrl)],
    };
  } else {
    if (!/^https?:\/\//.test(rawServerUrl)) {
      showError("Enter a full URL, starting with http:// or https://", serverErrorEl);
      return;
    }
    payload = { mode: "remote", serverUrl: rawServerUrl };
  }

  const result = await window.liferSetup.choose(payload);
  if (result && result.error) showError(result.error, serverErrorEl);
});
