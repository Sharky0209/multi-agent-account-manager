// SHA-256 of each original image supplied in sharky-icon.zip. Check complete
// file bytes, including the color profile, before packaging either platform.
import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const originals = {
  "1024": "e988caac24a0293662a267d1decdcdba4d4160ecb8269f6e9f5caf7c3bc78ce0",
  "120": "2fea568007f9c1d39ffa44e2bc29d49fd193780bc626fa5d3da36a7674789466",
  "152": "b2f168e8679ae534e9654e383452446203fecb39c92ac607efec16d6432f5ce4",
  "167": "a3493bee124a150b39f0e28f4c22e1b386872b4a39c6ec5669790d5360279baf",
  "180": "5f19b20e507295179e86ef34067f2d3c1225120c43d7326d9b9b4542bfae52bf",
  "20": "96eb424335b103f11e76fe0679f09061f45f2f901055d99be3642d331371a6eb",
  "256": "87fcbe9d460ba37aeb5da0a386dc350ab8c080d8c7017c1ba7fe832d1c05c66c",
  "29": "0296e3bb30cb8fba18ead9d9302e790049f5998f6dccb7fcc3636792cff27889",
  "40": "6e8195a619159081207b34c9e6e074755243bf569779bb1450807d9016f0082a",
  "512": "10a7b173d65d49dd741383806ea5d6d3f1fe524caa55ec80d2b00e7f287a0a99",
  "58": "a52a7e05a063400a723cd4dac88cfb5766b2c8397cff1cf21267919401ec2109",
  "60": "f78a00926bb7e8e3db89537f2cd9e58f0b54d81e4caefa6663ae1bda7fc49e88",
  "76": "697e9a4699b821dbd1742675edb48255c871444593d1c591a6ec38056e6aa420",
  "80": "fb6daa1989a69673ad297e90b10f56c975aa8aa42234d14bdb7de1370c07ae37",
  "87": "60a3095d859a31e21123555eb2659956630b3397ce01a4f0608829bde8322104",
  "ico": "f41741cda629644ed971919758d349bb5fdcfc7b4e26f50b8fbb28cbcadc8a9e",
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
