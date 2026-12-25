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
  for (const b of buttons) b.disabled = true;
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
    for (const b of buttons) b.disabled = false;
  }
}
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
