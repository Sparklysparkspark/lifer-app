// Builds the MOD-7 phone mockups (iOS and Android Material 3, light and dark) and screenshots them into ../.
// Run from the repo root: node docs/plans/mod-7-phone-mockups/src/build.mjs
import { writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { chromium } from "playwright";

const here = path.dirname(fileURLToPath(import.meta.url));

// Drawn close enough for a mockup. SF Symbols (iOS) and Material Symbols (Android) are named in the plan.
const ICON = {
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5l5 5"/>',
  chev: '<path d="M9 5l7 7-7 7"/>',
  back: '<path d="M15 4l-8 8 8 8"/>',
  backA: '<path d="M20 12H5M11 6l-6 6 6 6"/>',
  person:
    '<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="9.5" r="3.2"/><path d="M5.8 18.6c1.6-2.3 3.7-3.4 6.2-3.4s4.6 1.1 6.2 3.4"/>',
  more: '<circle cx="12" cy="5" r="1.4"/><circle cx="12" cy="12" r="1.4"/><circle cx="12" cy="19" r="1.4"/>',
  grid: '<rect x="4" y="4" width="7" height="7" rx="1.5"/><rect x="13" y="4" width="7" height="7" rx="1.5"/><rect x="4" y="13" width="7" height="7" rx="1.5"/><rect x="13" y="13" width="7" height="7" rx="1.5"/>',
  library:
    '<rect x="6.5" y="6.5" width="14" height="12" rx="2.5" transform="rotate(-6 13 12)"/><rect x="3.5" y="8" width="14" height="12" rx="2.5"/>',
  album: '<rect x="4" y="7" width="16" height="13" rx="2.5"/><path d="M6.5 4h11"/>',
  identify: '<circle cx="9" cy="14" r="4.5"/><circle cx="17" cy="14" r="4.5"/><path d="M9 9.5V5h6v4.5"/>',
  pin: '<path d="M12 21s-6.5-6.2-6.5-11a6.5 6.5 0 0 1 13 0c0 4.8-6.5 11-6.5 11z"/><circle cx="12" cy="10" r="2.4"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3M5.6 5.6l2.1 2.1M16.3 16.3l2.1 2.1M18.4 5.6l-2.1 2.1M7.7 16.3l-2.1 2.1"/>',
  sync: '<path d="M20 12a8 8 0 0 1-14 5M4 12a8 8 0 0 1 14-5M18 3v4h-4M6 21v-4h4"/>',
};
const icon = (n, size = 22, sw = 2, cls = "i") =>
  `<svg class="${cls}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[n]}</svg>`;

const TABS = {
  Collection: "grid",
  Gallery: "library",
  Library: "library",
  Albums: "album",
  Identify: "identify",
};
const SETS = [
  ["Wildlife only (today)", ["Collection", "Gallery", "Albums", "Identify"]],
  ["General only", ["Library", "Albums"]],
  ["Wildlife and General", ["Collection", "Library", "Albums", "Identify"]],
];

const swatch = ["#cfd4c4", "#d6cdb8", "#c8d0cf", "#d2d7c6", "#cbc6b4", "#d9ccb0"];
const swatchDark = ["#3b4238", "#453f33", "#36403f", "#3e443a", "#403c31", "#483f32"];
const grid = (dark, n, cols, h, gap = 2) =>
  `<div style="display:grid;grid-template-columns:repeat(${cols},1fr);gap:${gap}px">${Array.from({ length: n }, (_, i) => `<div class="photo" style="height:${h}px;background:${(dark ? swatchDark : swatch)[i % 6]}"></div>`).join("")}</div>`;
const cover = (dark, i, size = 52) =>
  `<div class="thumb" style="width:${size}px;height:${size}px;background:${(dark ? swatchDark : swatch)[i % 6]}"></div>`;

const LONG =
  "Harbour Point Provincial Park and Wildlife Management Area, north shore trailhead, second car park beyond the old cannery road";
const PLACES = [
  ["Harbour Point", "412 photos"],
  [LONG, "86 photos"],
  ["Cedar Flats", "1,204 photos"],
  ["Quiet Cove", "1 photo"],
  ["Millbrook Marsh", "233 photos"],
  ["Stonegate Reservoir", "58 photos"],
  ["Larch Hollow", "17 photos"],
  ["North Pier", "9 photos"],
];

/* ---------- iOS ---------- */

const status = `<div class="status"><span>9:41</span><span class="r"></span></div>`;
const iosTabs = (names, active) =>
  `<div class="edge"></div><nav class="tabbar glass" style="grid-template-columns:repeat(${names.length},1fr)${names.length === 2 ? ";left:90px;right:90px" : ""}">${names
    .map((k) => `<a class="${k === active ? "on" : ""}">${icon(TABS[k], 26, 1.9)}${k}</a>`)
    .join("")}</nav>`;
const iosPage = (title, dark, body, cap) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="ios.css"></head><body><div class="frame"><main class="phone ${dark ? "dark" : ""}">${status}${body}</main><p class="caption">${cap}</p></div></body></html>`;
const iosAccountBtn = `<div class="toolbar"><span></span><span class="round glass">${icon("person", 24, 1.8)}</span></div>`;
const iosTitle = (t) => `<div class="largetitle">${t}</div>`;
const iosSeg = (on) =>
  `<div class="seg" style="top:158px"><span class="${on === "Dates" ? "on" : ""}">Dates</span><span class="${on === "Places" ? "on" : ""}">Places</span></div>`;
const iosHead = (t) => `<div class="ghead" style="padding:14px 16px 6px">${t}</div>`;

const ios = (dark) => ({
  "01-tab-bars": iosPage(
    "Tab bars",
    dark,
    `<div class="largetitle" style="top:70px;font-size:28px">Tab bar by mode</div>
    ${SETS.map(
      ([label, names], i) =>
        `<div style="position:absolute;left:0;right:0;top:${130 + i * 190}px;height:170px"><div class="ghead" style="padding:0 20px">${label}</div>${iosTabs(names, names.includes("Library") ? "Library" : "Collection").replace("bottom:22px", "")}</div>`,
    ).join("")}`,
    "Library (every mode that is on) replaces Gallery, so Wildlife with General is still four tabs. General alone is Library and Albums. Icons: Library photo.on.rectangle.angled, Places mappin.and.ellipse (both exist in SF Symbols 7). No mode switcher on the phone.",
  ),
  "02-library-dates": iosPage(
    "Library, Dates",
    dark,
    `${iosAccountBtn}${iosTitle("Library")}${iosSeg("Dates")}
    <div class="scroll" style="top:206px">${iosHead("November 2026, Harbour Point")}${grid(dark, 9, 3, 130)}${iosHead("October 2026, Cedar Flats")}${grid(dark, 6, 3, 130)}</div>
    ${iosTabs(SETS[2][1], "Library")}`,
    "Dates is today's Gallery timeline under a native segmented control, the same pattern as Albums | Trips (T6, MR1, MR3). Month and place headings stay. Search lives in the title area as in Gallery.",
  ),
  "03-places-list": iosPage(
    "Places",
    dark,
    `${iosAccountBtn}${iosTitle("Library")}${iosSeg("Places")}
    <div class="searchfield" style="top:204px">${icon("search", 19, 2.2)}Search 3,000 places</div>
    <div class="scroll" style="top:258px"><div class="group">${PLACES.map(
      ([n, c], i) =>
        `<div class="row lead">${cover(dark, i)}<div class="tx"><span class="t" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${n}</span></div><span class="v" style="white-space:nowrap">${c}</span><span style="color:var(--muted);opacity:.6">${icon("chev", 16, 2.4)}</span></div>`,
    ).join("")}</div></div>
    ${iosTabs(SETS[2][1], "Library")}`,
    "Places at the extremes: 3,000 places, a 200-character name that wraps to two lines and cuts off, a place with one photo (singular), counts that never push the name off screen. Sorted by photo count, with search (MR2, MR7, extremes rule).",
  ),
  "04-place-photos": iosPage(
    "A place's photos",
    dark,
    `<div class="toolbar"><span class="capsule-btn glass" style="padding:0 14px 0 8px">${icon("back", 22, 2.2)}Places</span><span class="round glass">${icon("more", 22, 1.8)}</span></div>
    ${iosTitle("Harbour Point")}<div style="position:absolute;top:154px;left:16px;font-size:15px;color:var(--muted)">412 photos</div>
    <div class="scroll" style="top:190px">${grid(dark, 18, 3, 130)}</div>
    ${iosTabs(SETS[2][1], "Library")}`,
    "The Photos screen with a place as its title and a Places back button (MR13). Same grid, viewer and pinch as everywhere else.",
  ),
  "05-account-sheet": iosPage(
    "Account sheet, Wildlife off",
    dark,
    `${iosAccountBtn}${iosTitle("Library")}${iosSeg("Dates")}<div class="scroll" style="top:206px">${grid(dark, 6, 3, 130)}</div>${iosTabs(SETS[1][1], "Library")}
    <div class="dim"></div>
    <section class="sheet"><div style="display:flex;justify-content:center;padding:10px 0 4px"><span style="width:36px;height:5px;border-radius:3px;background:var(--fill)"></span></div>
      <div style="font-size:20px;font-weight:700;text-align:center;padding:10px 0 6px">Your Lifer</div>
      <div class="group" style="margin-top:12px"><div class="row"><div class="tx"><span class="t">Up to date</span><span class="s">Synced with Home computer. 2 minutes ago</span></div></div><div class="row"><span class="t link">Sync now</span></div></div>
      <div class="group" style="margin-top:16px"><div class="row"><span class="t">Settings</span><span style="flex:1"></span><span style="color:var(--muted);opacity:.6">${icon("chev", 16, 2.4)}</span></div></div>
      <div class="gfoot">1.2 GB on this phone</div></section>`,
    "Wildlife off: the Stats and Regions rows are gone, because Stats is species-first and would be a page of zeros. Only Settings remains. With Wildlife on, the sheet is today's (open decision 4).",
  ),
  "06-settings-wildlife-off": iosPage(
    "Settings, Wildlife off",
    dark,
    `<div class="toolbar"><span class="capsule-btn glass" style="padding:0 14px 0 8px">${icon("back", 22, 2.2)}Library</span><span></span></div>${iosTitle("Settings")}
    <div class="scroll" style="top:166px"><div class="ghead">Connection</div><div class="group"><div class="row"><div class="tx"><span class="t">Home computer</span><span class="s">Connected</span></div></div><div class="row"><span class="t">Sync now</span></div></div>
    <div class="ghead">Smart search offline</div><div class="group"><div class="row"><div class="tx"><span class="t">Smart search offline</span><span class="s">412 MB on this phone. Search works with no signal.</span></div></div></div>
    <div class="ghead">Offline identification</div><div class="group"><div class="row"><span class="t" style="color:var(--danger)">Remove offline identification</span></div></div>
    <div class="gfoot">Identify needs Wildlife. The files are still on this phone, so removing them frees the space.</div></div>`,
    "Wildlife off: the Offline identification group shows only Remove, and only while its files are still on the phone. Nothing offers to download it. Once removed the whole group disappears.",
  ),
});

/* ---------- Android ---------- */

const andTabs = (names, active) =>
  `<nav class="navbar" style="grid-template-columns:repeat(${names.length},1fr)">${names
    .map(
      (k) => `<a class="${k === active ? "on" : ""}"><span class="pill">${icon(TABS[k], 24, 2, "icon")}</span>${k}</a>`,
    )
    .join("")}</nav>`;
const andPage = (title, dark, body, cap) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="m3.css"></head><body><div class="frame"><main class="phone ${dark ? "dark" : ""}">${body}</main><p class="caption">${cap}</p></div></body></html>`;
const andSearch = (ph) =>
  `<div class="statusgap"></div><div class="searchbar">${icon("search", 24, 2, "icon")}<span class="ph">${ph}</span><span class="avatar">S</span></div>`;
const andTabsRow = (on) =>
  `<div class="tabs" style="margin-top:8px"><button class="${on === "Dates" ? "on" : ""}">Dates</button><button class="${on === "Places" ? "on" : ""}">Places</button></div>`;
const andHead = (t) => `<div style="padding:14px 16px 6px;font-size:14px;font-weight:500">${t}</div>`;

const android = (dark) => ({
  "01-tab-bars": andPage(
    "Tab bars",
    dark,
    `<div class="statusgap"></div><h1 style="margin:16px 20px 0;font-size:22px;font-weight:400">Navigation bar by mode</h1>
    ${SETS.map(
      ([label, names], i) =>
        `<div style="position:absolute;left:0;right:0;top:${100 + i * 190}px;height:170px"><div class="label-sm" style="padding:0 20px">${label}</div>${andTabs(names, names.includes("Library") ? "Library" : "Collection").replace(".navbar", ".navbar")}</div>`,
    ).join("")}`,
    "Same sets as iOS. Library replaces Gallery. Icons: Library photo_library, Places place (both exist in Material Symbols). Two destinations is fine for a Material navigation bar (the minimum is three, so General alone may use a plain top tab row instead: open for review).",
  ),
  "02-library-dates": andPage(
    "Library, Dates",
    dark,
    `${andSearch("Search photos, e.g. harbour at dusk")}${andTabsRow("Dates")}
    ${andHead("November 2026 <span style='font-weight:400;color:var(--on-surface-variant)'>Harbour Point</span>")}${grid(dark, 9, 3, 136)}${andHead("October 2026 <span style='font-weight:400;color:var(--on-surface-variant)'>Cedar Flats</span>")}${grid(dark, 6, 3, 136)}
    ${andTabs(SETS[2][1], "Library")}`,
    "Dates and Places are Material primary tabs, as Albums | Trips already are on Android (T6, MR1, MR3). The timeline is today's Gallery with month and place headings.",
  ),
  "03-places-list": andPage(
    "Places",
    dark,
    `${andSearch("Search 3,000 places")}${andTabsRow("Places")}
    <div class="list">${PLACES.map(
      ([n, c], i) =>
        `<div class="item" style="padding:8px 16px">${cover(dark, i, 56).replace("thumb", "photo thumb")}<span class="text"><span class="t" style="display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden">${n}</span><span class="s">${c}</span></span></div>`,
    ).join("")}</div>
    ${andTabs(SETS[2][1], "Library")}`,
    "Places at the extremes: 3,000 places, a 200-character name wrapped to two lines and cut off, a place with one photo (singular). Count sits under the name so a long name never loses it (MR2, MR7, extremes rule).",
  ),
  "04-place-photos": andPage(
    "A place's photos",
    dark,
    `<div class="statusgap"></div><div class="topbar"><button class="iconbtn" aria-label="Back">${icon("backA", 24, 2, "icon")}</button><h1>Harbour Point</h1><button class="iconbtn" aria-label="More">${icon("more", 24, 2, "icon")}</button></div>
    <div style="padding:0 16px 10px 68px;margin-top:-8px;font-size:14px;color:var(--on-surface-variant)">412 photos</div>${grid(dark, 18, 3, 136)}
    ${andTabs(SETS[2][1], "Library")}`,
    "The Photos screen with the place as its top app bar title and a back arrow to Places (MR13).",
  ),
  "05-account-sheet": andPage(
    "Account sheet, Wildlife off",
    dark,
    `${andSearch("Search photos")}${andTabsRow("Dates")}${grid(dark, 6, 3, 136)}${andTabs(SETS[1][1], "Library")}
    <div style="position:absolute;inset:0;background:rgba(0,0,0,.4)"></div>
    <section style="position:absolute;left:0;right:0;bottom:0;background:var(--surface-container);border-radius:var(--r-xl) var(--r-xl) 0 0;padding-bottom:28px">
      <div style="display:flex;justify-content:center;padding:16px 0 8px"><span style="width:32px;height:4px;border-radius:var(--r-full);background:var(--outline)"></span></div>
      <h2 style="margin:0;padding:4px 24px 8px;font-size:22px;font-weight:400">Your Lifer</h2>
      <div class="item"><span class="text"><span class="t">Up to date</span><span class="s">Synced with Home computer. 2 minutes ago</span></span></div>
      <div class="item"><span class="text"><span class="t" style="color:var(--primary)">Sync now</span></span></div>
      <div class="divider"></div>
      <div class="item"><span class="text"><span class="t">Settings</span></span></div>
      <div class="s" style="padding:8px 24px 0;font-size:14px;color:var(--on-surface-variant)">1.2 GB on this phone</div></section>`,
    "Wildlife off: Stats and Regions rows are hidden, only Settings remains (open decision 4).",
  ),
  "06-settings-wildlife-off": andPage(
    "Settings, Wildlife off",
    dark,
    `<div class="statusgap"></div><div class="topbar"><button class="iconbtn" aria-label="Back">${icon("backA", 24, 2, "icon")}</button><h1>Settings</h1></div>
    <div class="subheader">Connection</div><div class="item"><span class="text"><span class="t">Home computer</span><span class="s">Connected</span></span></div><div class="item"><span class="text"><span class="t">Sync now</span></span></div>
    <div class="divider"></div><div class="subheader">Smart search offline</div><div class="item"><span class="text"><span class="t">Smart search offline</span><span class="s">412 MB on this phone. Search works with no signal.</span></span></div>
    <div class="divider"></div><div class="subheader">Offline identification</div><div class="item"><span class="text"><span class="t" style="color:var(--error)">Remove offline identification</span><span class="s">Identify needs Wildlife. Removing frees the space.</span></span></div>`,
    "Wildlife off: the group holds only Remove, and only while the files are still on the phone.",
  ),
});

const out = {};
for (const dark of [false, true]) {
  for (const [name, html] of Object.entries(ios(dark))) out[`ios-${name}${dark ? "-dark" : ""}`] = html;
  for (const [name, html] of Object.entries(android(dark))) out[`android-${name}${dark ? "-dark" : ""}`] = html;
}
for (const [name, html] of Object.entries(out)) writeFileSync(path.join(here, `${name}.html`), html);

const browser = await chromium.launch();
const tab = await browser.newPage({ viewport: { width: 412, height: 1100 }, deviceScaleFactor: 2 });
for (const name of Object.keys(out)) {
  await tab.goto(pathToFileURL(path.join(here, `${name}.html`)).href);
  await tab.evaluate(() => document.fonts.ready);
  await tab.locator(".frame").screenshot({ path: path.join(here, "..", `${name}.png`) });
}
await browser.close();
console.log(`wrote ${Object.keys(out).length} screenshots`);
