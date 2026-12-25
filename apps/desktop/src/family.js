// The family page's logic (family.html), kept out of the page so the CSP needs no inline scripts.
const { invoke } = window.__TAURI__.core;
const params = new URLSearchParams(location.hash.slice(1));
const me = window.__LIFER_APP__ === "beaver" ? "Beaver" : "Lifer";
const other = params.get("other") || "The other app";
const library = params.get("library") === "1";
// The library was brought over to the other app; gone: that app and its copy were removed since.
const moved = params.get("moved") === "1";
const gone = moved && params.get("gone") === "1";
const at = Number(params.get("at"));
const date = at > 0 ? new Date(at * 1000).toLocaleDateString(undefined, { dateStyle: "long" }) : "";
const $ = (id) => document.getElementById(id);
const buttons = ["open", "take-over", "setup"].map($);

document.title = me;
if (gone) {
  $("title").textContent = `${other}'s copy of your library isn't on this computer anymore`;
  $("lead").textContent = `Changes made in ${other} aren't in your old library.`;
  $("open").textContent = date ? `Open my library as it was on ${date}` : "Open my library as it was";
} else if (moved) {
  // A torn marker names no app: nothing to open, Move back still works.
  $("title").textContent = params.get("other")
    ? `Your library now lives in ${other}`
    : "Your library now lives in another app";
  $("open").hidden = !params.get("other");
  $("lead").textContent = date ? `Moved on ${date}.` : "";
  $("open").textContent = `Open ${other}`;
  $("take-over").textContent = `Move back to ${me}`;
} else {
  $("title").textContent = library ? `This library belongs to ${other}` : `${other} is open`;
  $("lead").textContent = library
    ? `Open it in ${other}, or choose another library.`
    : `Only one of ${me} and ${other} can be open at a time.`;
  $("open").textContent = `Open ${other}`;
  $("take-over").textContent = `Quit ${other} and open ${me}`;
}
$("take-over").hidden = library || gone;
$("setup").hidden = !library;

// Move back's progress, from the job's own status while its command runs.
function movingText(s) {
  if (s.phase === "copying") return `Moving your library back… ${Math.round(s.fraction * 100)}%`;
  if (s.phase === "switching") return "Opening your library…";
  return s.phase === "verifying" ? "Checking the copy…" : "";
}
async function run(command, waiting) {
  const timer =
    command === "handover_move_back"
      ? setInterval(async () => {
          const text = movingText(await invoke("bring_over_status").catch(() => ({})));
          if (text) $("status").textContent = text;
        }, 700)
      : 0;
  for (const b of allButtons()) b.disabled = true;
  $("error").hidden = true;
  $("status").textContent = waiting;
  $("status").hidden = !waiting;
  try {
    await invoke(command);
  } catch (error) {
    clearInterval(timer);
    $("status").hidden = true;
    $("error").textContent = String(error);
    $("error").hidden = false;
    for (const b of allButtons()) b.disabled = false;
  }
}
const allButtons = () => [...buttons, ...document.querySelectorAll("#backup-list button")];

// The copies a bring-over or Move back set aside here, which this app's Settings can't reach now.
const BACKUP_NAME = /^(\d{4})-(\d{2})-(\d{2}) (.+) before (bring-over|move back)(?: \(\d+\))?$/;
function backupLabel(b) {
  if (b.id === "other") return `Your ${me === "Beaver" ? "Lifer" : "Beaver"} library before it came over`;
  const m = BACKUP_NAME.exec(b.id);
  if (!m) return b.label;
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])).toLocaleDateString(undefined, {
    dateStyle: "long",
  });
  return m[5] === "bring-over" ? `${m[4]} before the bring-over, ${day}` : `${m[4]} before moving back, ${day}`;
}
function size(bytes) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  for (; bytes >= 1000 && i < units.length - 1; i++) bytes /= 1000;
  return `${bytes.toLocaleString(undefined, { maximumFractionDigits: i === 0 || bytes >= 100 ? 0 : 1 })} ${units[i]}`;
}
async function showBackups() {
  const backups = await invoke("library_backups").catch(() => []);
  $("backup-list").replaceChildren(
    ...backups.map((b) => {
      const li = document.createElement("li");
      const text = document.createElement("div");
      text.textContent = backupLabel(b);
      const small = document.createElement("small");
      small.textContent = size(b.bytes);
      text.append(small);
      const remove = document.createElement("button");
      remove.textContent = "Remove";
      remove.setAttribute("aria-label", `Remove ${backupLabel(b)}`);
      remove.disabled = $("take-over").disabled; // A Move back is running.
      remove.addEventListener("click", () => removeBackup(b, remove));
      li.append(text, remove);
      return li;
    }),
  );
  $("backups").hidden = !backups.length;
}
async function removeBackup(b, button) {
  const name = backupLabel(b);
  const answer = await invoke("plugin:dialog|message", {
    title: "Remove this backup?",
    message: `${name} is deleted for good. Your photos aren't touched.`,
    kind: "warning",
    buttons: { OkCancelCustom: ["Remove", "Cancel"] },
  }).catch(() => "Cancel");
  // Custom labels come back as the label on some platforms, Ok on others.
  if (answer !== "Ok" && answer !== "Remove") return;
  button.disabled = true;
  $("error").hidden = true;
  try {
    await invoke("library_backup_remove", { id: b.id });
  } catch (error) {
    $("error").textContent = String(error);
    $("error").hidden = false;
  }
  await showBackups();
}
if (moved) void showBackups();
$("open").addEventListener("click", () =>
  gone ? run("handover_use_old_copy", "Opening your library…") : run("family_open_other", ""),
);
$("take-over").addEventListener("click", () =>
  moved
    ? run("handover_move_back", "Moving your library back…")
    : run("family_take_over", `Waiting for ${other} to quit…`),
);
$("setup").addEventListener("click", () => location.assign("picker.html#choose"));
// Opened by the other app's Move back: it is already chosen.
if (moved && !gone && params.get("moveBack") === "1") $("take-over").click();
