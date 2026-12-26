// SHA-256 of each original image supplied in sharky-icon.zip. Check complete
// file bytes, including the color profile, before packaging either platform.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const originals = {
  "1024": "66097e507b61fdcdf16e2614add499f24e45761789242d4e27693e288b56a1d5",
  "120": "6a5f6ffbf298ebb1a9dfcda307b409201e7581bd014f515a35e5b08b4e780409",
  "152": "698adece324f15d006b635c4d6dca94b26ea595ddd29ce559bf9d40a1aeafd20",
  "167": "daac8224fbd01a934549e52edf7f38abacd631303a963468ab9ead6960ddcea1",
  "180": "cb4baab0c848ac0fcc9effdb412c3ebcfe70c0f40a7524290406c8e776059917",
  "20": "fd99c0e9db6c7745ddd37793c4146e3f0e9bde8bcb8a109e2e9cdfc0c8d1e78f",
  "256": "228ba7ee76f440b44c5eac631f33834ae2ffd87a41b224a6a67c29ab043efded",
  "29": "12c44cf206b24cfbc492c6bdeb0962ab067bbc51ed31833482dee771889ce034",
  "40": "12175c8fa9899b5c3159ae6be269bb2dfd99d421f0029835dfdce63ef4a40470",
  "512": "da8b155acb8c9c20fc2b24d521d2726321105d4df370c6195cf230da0780533e",
  "58": "b1604b9d0acdeb9d5dc0d8e1822cb958513d0d75a63a99ab4882903c6888a930",
  "60": "7b54d52607b791a5038e689bc4988eb0859129a00fdf8d0ea6f432e568148dfc",
  "76": "28700a4eaa7c91f1a152a727435f9f134b322ef9ce65460da764c365064bdaf2",
  "80": "1c4b53a10d165d1b326f2c8d33a1c142e628dc8f3eaa58b095410becf71058db",
  "87": "d239c46b9a44176be40c5dd00188984cb9ff12da256864c3ab8920dcda5f67ea",
  "ico": "9165b6df000df6c174789853bad6e4203228cd279e9c092f80e031a843505102",
};
const checked = new Set();
function check(file, size) {
  const bytes = readFileSync(new URL("../" + file, import.meta.url));
  assert.equal(createHash("sha256").update(bytes).digest("hex"), originals[size], file);
  if (size !== "ico") {
    assert.equal(bytes.readUInt32BE(16), size, file);
    assert.equal(bytes.readUInt32BE(20), size, file);
  }
  checked.add(String(size));
}

check("src-tauri/icons/sharky-icon-1024.png", 1024);
check("src-tauri/icons/icon.ico", "ico");
check("public/logos/sharky.png", 256);
check("public/logos/sharky-512.png", 512);
const ios = readdirSync(new URL("../src-tauri/icons/ios", import.meta.url)).filter(n => n.endsWith(".png"));
assert.equal(ios.length, 18);
for (const name of ios) {
  const [, points, scale] = name.match(/^AppIcon-([\d.]+)(?:x[\d.]+)?@(\d)x(?:-1)?\.png$/);
  check("src-tauri/icons/ios/" + name, Number(points) * Number(scale));
}
assert.deepEqual(checked, new Set(Object.keys(originals)));
console.log(`${checked.size} supplied files verified, including all ${ios.length} iOS icon slots.`);
