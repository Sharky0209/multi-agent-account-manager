// SHA-256 of each original image supplied in sharky-icon.zip. Check complete
// file bytes, including the color profile, before packaging either platform.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const originals = {
  "1024": "f7fc5baa8212a33a0161614fc9ab20915dda05f77e80d63ec902230942775c5e",
  "120": "1454a116915e36b334fd25de705c0aede6d49b6917f7cb94a5ee62fcdf3dfc60",
  "152": "c20d47bd060b16e88cc2c06da2f56f83590ab715dd40ef39a62263ee1d45fe00",
  "167": "067d7f74a8e2b3bed9bea506e4c7ddd3e68a3c36ebd9f00fc13ba93a9540c753",
  "180": "286377079d8903c75d69e69eceab05b83f610f278d489e263675c72eccd8453c",
  "20": "7d17be0d650dcae196387e4705e1d4b93b68898c4cb627cf2d057f79c2afbd0e",
  "256": "250509cdd150a12f08b388d963535c3799d1a22e67b33612a3b6f6213642bdd6",
  "29": "5346f324a4b4c41e6186a70103590a8f46419f9b7a63ef3131a4fd6958a584e5",
  "40": "a0a0348997043036fb09dd076930a9611b94d86d2903ca48cd2c27d3fe0d7cb2",
  "512": "8e7ed4a6be3bff8507e49403ee4a020a57ac83dc15e4ea3677fc1a2fd5c773ab",
  "58": "ec9023b0b38bf6feac5ebb91d45dc8a85555064f704f6789f9b1b6ec56831feb",
  "60": "e946717fdece57d1f8831697e858630e1efc17e1cf4e8b63f19ec6ef1a0c85c3",
  "76": "d9156e6051f90faf0c52d5ca6be6e0c62774f3654f48bc5a5d9705a0c10a4fed",
  "80": "4b99f423cc0da25a62281dae43718d0af30bed4d7f052610227d52467cada3ef",
  "87": "94be6548e08e14fb343408a6a7586dd0bd58721255dfbe3082459230105d2266",
  "ico": "df4a281d8b148a955e5a2b697448cce4ab3a02c66ae41f276aab01c4202bcf25"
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
