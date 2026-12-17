import { readFileSync, writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const at = name => new URL(name, import.meta.url);
const source = readFileSync(at("./sharky-muse-sidebar.js"), "utf8").trim();
const marker = /(?<=\/\/ BEGIN SHARKY MUSE PROBE\n)[\s\S]+?(?=\n\/\/ END SHARKY MUSE PROBE)/;
const variants = [
  [at("../src-tauri/plugins/account-session/ios/Sources/SharkyDrawer.swift"),
    text => 'private let museSidebarProbe = #"""\n' + text + '\n"""#',
    snippet => snippet.split("\n").slice(1, -1).join("\n")],
  [at("../src-tauri/plugins/account-session/android/src/main/java/com/ldjx/accountmanager/SharkyDrawer.kt"),
    text => 'private val museSidebarProbe =\n' + text.split("\n").map((line, i) =>
      '    ' + JSON.stringify((i ? '\n' : '') + line).replaceAll("$", () => "\\$")).join(" +\n"),
    snippet => snippet.split("\n").slice(1).map(line =>
      JSON.parse(line.trim().replace(/ \+$/, "").replaceAll("\\$", () => "$"))).join("")],
];
for (const [file, render, decode] of variants) {
  const old = readFileSync(file, "utf8");
  assert.match(old, marker, file.pathname);
  const next = old.replace(marker, () => render(source));
  assert.equal(decode(next.match(marker)[0]), source, file.pathname + " native round trip");
  if (process.argv.includes("--check")) assert.equal(old, next, file.pathname);
  else writeFileSync(file, next);
}
