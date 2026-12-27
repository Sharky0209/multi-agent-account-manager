import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const pins = JSON.parse(readFileSync(new URL("./sharky-icon-hashes.json", import.meta.url), "utf8"));
const dir = "src-tauri/icons/";
const icons = readdirSync(new URL("../" + dir, import.meta.url), { recursive: true })
  .filter(f => /\.(png|ico|icns)$/.test(f)).map(f => dir + f.replaceAll("\\", "/"));
const logos = ["public/logos/sharky.png", "public/logos/sharky-512.png", "website/assets/sharky.png"];
assert.deepEqual([...icons, ...logos].sort(), Object.keys(pins).sort());
const ios = icons.filter(f => f.startsWith(dir + "ios/"));
assert.equal(ios.length, 18);
assert.equal(icons.filter(f => f.startsWith(dir + "android/")).length, 15);

for (const [file, [size, digest]] of Object.entries(pins)) {
  const bytes = readFileSync(new URL("../" + file, import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), digest, file);
  if (!file.endsWith(".png")) continue;
  assert.equal(bytes.toString("hex", 0, 8), "89504e470d0a1a0a", file);
  assert.equal(bytes.readUInt32BE(16), size, file);
  assert.equal(bytes.readUInt32BE(20), size, file);
  if (ios.includes(file)) {
    const [, points, scale] = file.match(/\/AppIcon-([\d.]+)(?:x[\d.]+)?@(\d)x(?:-1)?\.png$/);
    assert.equal(size, Number(points) * Number(scale), file);
    assert.equal(bytes[25], 2, "Expected opaque RGB for " + file);
  }
}
assert.equal(pins[dir + "sharky-icon-1024.png"][0], 1024);
assert.deepEqual(pins[dir + "sharky-icon-1024.png"], pins[dir + "ios/AppIcon-512@2x.png"]);
assert.deepEqual(pins[logos[0]], pins[dir + "128x128@2x.png"]);
assert.deepEqual(pins[logos[1]], pins[dir + "icon.png"]);
assert.deepEqual(pins[logos[2]], pins[logos[0]]);
console.log(Object.keys(pins).length + " assets verified, including 18 iOS and 15 Android icons.");
