// Unmodified personal-use Zpix by SolidZORO. See public/fonts/NOTICE.txt.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const source = "https://github.com/SolidZORO/zpix-pixel-font/releases/download/v3.3.0/";
const hash = data => createHash("sha256").update(data).digest("hex");
function ensure(name, destination, expected) {
  const folder = new URL(destination, import.meta.url);
  const file = new URL(name, folder);
  if (existsSync(file) && hash(readFileSync(file)) === expected) return;
  const bytes = execFileSync("curl", [
    "--fail", "--silent", "--show-error", "--location", "--retry", "3",
    "--proto", "=https", "--max-time", "120", source + name,
  ], { maxBuffer: 6 * 1024 * 1024 });
  if (hash(bytes) !== expected) throw new Error("SHA256 mismatch for " + name);
  mkdirSync(folder, { recursive: true });
  writeFileSync(file, bytes);
}

ensure("zpix.woff2", "../public/fonts/", "1d6b356bba81ac3746889be39853042833ecebfc16afa8584ac462dafc162610");
if (process.argv.includes("--native") || ["ios", "android"].includes(process.env.TAURI_ENV_PLATFORM)) {
  ensure("zpix.ttf", "../src-tauri/fonts/",
    "a67917d94bb597acbdf3bfe1cf97047cc3e1cdd3839d21da188e35cc0737e828");
  const android = new URL("../src-tauri/plugins/account-session/android/src/main/assets/", import.meta.url);
  mkdirSync(android, { recursive: true });
  writeFileSync(new URL("zpix.ttf", android), readFileSync(new URL("../src-tauri/fonts/zpix.ttf", import.meta.url)));
}

