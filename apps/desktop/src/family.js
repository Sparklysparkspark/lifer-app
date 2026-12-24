// The family page's logic (family.html), kept out of the page so the CSP needs no inline scripts.
const { invoke } = window.__TAURI__.core;
const params = new URLSearchParams(location.hash.slice(1));
const me = window.__LIFER_APP__ === "beaver" ? "Beaver" : "Lifer";
const other = params.get("other") || "The other app";
const library = params.get("library") === "1";
const $ = (id) => document.getElementById(id);
const buttons = ["open", "take-over", "setup"].map($);

document.title = me;
$("title").textContent = library ? `This library belongs to ${other}` : `${other} is open`;
$("lead").textContent = library
  ? `Open it in ${other}, or choose another library.`
  : `Only one of ${me} and ${other} can be open at a time.`;
$("open").textContent = `Open ${other}`;
$("take-over").textContent = `Quit ${other} and open ${me}`;
$("take-over").hidden = library;
$("setup").hidden = !library;

async function run(command, waiting) {
  for (const b of buttons) b.disabled = true;
  $("error").hidden = true;
  $("status").textContent = waiting;
  $("status").hidden = !waiting;
  try {
    await invoke(command);
  } catch (error) {
    $("status").hidden = true;
    $("error").textContent = String(error);
    $("error").hidden = false;
    for (const b of buttons) b.disabled = false;
  }
}
$("open").addEventListener("click", () => run("family_open_other", ""));
$("take-over").addEventListener("click", () => run("family_take_over", `Waiting for ${other} to quit…`));
$("setup").addEventListener("click", () => location.assign("picker.html#choose"));
