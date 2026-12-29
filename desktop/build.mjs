// Builds the app.
//
//   node build.mjs [--install] [--zip] [--platform win32|linux|darwin] [--arch x64|arm64]
//                  [--sign "Name"|none] [--notarize profile]
//
// --install puts it into /Applications, --zip makes a file to share.
// --notarize sends it to Apple, with the credentials that `xcrun notarytool store-credentials`
// saved under that name in the keychain. It needs --sign "Developer ID Application".
//
// The files needed at run time are copied into a separate folder first, so that nothing else
// from this repository, such as tests or keys, can end up in the app.
import { packager } from "@electron/packager";
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs, promisify } from "node:util";

const run = promisify(execFile);
const HERE = import.meta.dirname;
const REPO = path.join(HERE, "..");
const OUT = path.join(HERE, "out");
const STAGE = path.join(OUT, "stage");
const NAME = "Manyrein";
const ID = "app.manyrein.desktop";
const { version } = JSON.parse(fs.readFileSync(path.join(HERE, "../package.json"), "utf8"));
const { values } = parseArgs({
  options: {
    install: { type: "boolean" },
    zip: { type: "boolean" },
    notarize: { type: "string" },
    platform: { type: "string", default: process.platform },
    arch: { type: "string", default: process.arch },
    sign: { type: "string" },
  },
});

const say = (text) => console.log(text);

if (values.notarize)
  await run("/usr/bin/xcrun", ["notarytool", "history", "--keychain-profile", values.notarize]).catch(
    (error) => {
      say(
        `Apple cannot be asked: ${(error.stderr || error.message).trim()}\nSave the credentials first: xcrun notarytool store-credentials ${values.notarize}`,
      );
      process.exit(1);
    },
  );

/** Copies the files that belong into the app to the staging folder. */
function stage() {
  fs.rmSync(STAGE, { recursive: true, force: true });
  const copy = (from, to = from) =>
    fs.cpSync(path.join(REPO, from), path.join(STAGE, to), { recursive: true });
  for (const name of ["server", "web", "engine.json", "LICENSE", "NOTICE"])
    if (fs.existsSync(path.join(REPO, name))) copy(name);
  for (const name of fs.readdirSync(HERE))
    if (/\.(?:mjs|cjs|js|html)$/.test(name) && name !== "build.mjs") copy(`desktop/${name}`);
  fs.writeFileSync(
    path.join(STAGE, "package.json"),
    JSON.stringify(
      {
        name: "manyrein",
        productName: NAME,
        version,
        description: "Many models, one harness",
        license: "Apache-2.0",
        type: "module",
        main: "desktop/main.mjs",
      },
      null,
      2,
    ),
  );
}

/** Renders icon.svg as .icns and .ico, in all sizes the systems ask for. */
async function icon() {
  const file = path.join(HERE, "icon.svg");
  if (process.platform !== "darwin") return undefined; // needs macOS tools; without them the app gets the default icon
  const set = path.join(OUT, "icon.iconset");
  fs.rmSync(set, { recursive: true, force: true });
  fs.mkdirSync(set, { recursive: true });
  const large = path.join(OUT, "icon.png");
  await run("/usr/bin/sips", ["-s", "format", "png", file, "--out", large]);
  for (const size of [16, 32, 128, 256, 512])
    for (const scale of [1, 2])
      await run("/usr/bin/sips", [
        "-z",
        String(size * scale),
        String(size * scale),
        large,
        "--out",
        path.join(set, `icon_${size}x${size}${scale > 1 ? "@2x" : ""}.png`),
      ]);
  await run("/usr/bin/iconutil", ["-c", "icns", set, "-o", path.join(OUT, "icon.icns")]);
  // An .ico file is a short header in front of a PNG.
  const png = fs.readFileSync(path.join(set, "icon_256x256.png"));
  const head = Buffer.alloc(22);
  for (const [at, value] of [
    [2, 1],
    [4, 1],
    [10, 1],
    [12, 32],
  ])
    head.writeUInt16LE(value, at);
  head.writeUInt32LE(png.length, 14);
  head.writeUInt32LE(22, 18);
  fs.writeFileSync(path.join(OUT, "icon.ico"), Buffer.concat([head, png]));
  return path.join(OUT, "icon"); // the packager appends the extension
}

const PLIST = {
  LSApplicationCategoryType: "public.app-category.developer-tools",
  LSMinimumSystemVersion: "13.0",
  NSHighResolutionCapable: true,
  NSSupportsAutomaticGraphicsSwitching: true,
  NSAppleEventsUsageDescription:
    "A model asks before it steers another program, and only then this app talks to it.",
  NSDesktopFolderUsageDescription: "Only if you choose a project folder that lies there.",
  NSDocumentsFolderUsageDescription: "Only if you choose a project folder that lies there.",
  NSDownloadsFolderUsageDescription: "Only if you choose a project folder that lies there, or save a file.",
  NSLocalNetworkUsageDescription:
    "For models that run on your own computers, and for security tests in your own network.",
  CFBundleDocumentTypes: [
    {
      CFBundleTypeName: `${NAME} setup`,
      CFBundleTypeRole: "Editor",
      LSHandlerRank: "Owner",
      LSItemContentTypes: [`${ID}.setup`],
    },
    {
      CFBundleTypeName: "Folder",
      CFBundleTypeRole: "Viewer",
      LSHandlerRank: "Alternate",
      LSItemContentTypes: ["public.folder"],
    },
  ],
  UTExportedTypeDeclarations: [
    {
      UTTypeIdentifier: `${ID}.setup`,
      UTTypeDescription: `${NAME} setup`,
      UTTypeConformsTo: ["public.json"],
      UTTypeTagSpecification: { "public.filename-extension": ["manyrein"] },
    },
  ],
};

const ENTITLEMENTS = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>com.apple.security.cs.allow-jit</key><true/>
<key>com.apple.security.automation.apple-events</key><true/>
</dict></plist>
`;

/**
 * Electron has switches inside its binary ("fuses"). This turns off two that would let any
 * program of the same user run code inside this app, which may have permission to see and
 * control the screen: NODE_OPTIONS, and the debugger that a signal can open.
 */
function closeDoors(binary) {
  const mark = "dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX"; // followed by one byte each for the version, the number of fuses, and every fuse
  const bytes = fs.readFileSync(binary);
  const at = bytes.indexOf(mark) + mark.length;
  if (at < mark.length || bytes[at] !== 1 || bytes[at + 1] < 4)
    throw new Error("This version of Electron keeps its switches in another way.");
  for (const nth of [2, 3]) bytes[at + 2 + nth] = "0".charCodeAt(0);
  fs.writeFileSync(binary, bytes);
}

/**
 * Signs the app. macOS ties permissions such as Accessibility to the signature: with your
 * own certificate they survive a new build, without one macOS asks again.
 */
async function sign(app) {
  const entitlements = path.join(OUT, "entitlements.plist");
  fs.writeFileSync(entitlements, ENTITLEMENTS);
  const { stdout } = await run("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"]).catch(
    () => ({ stdout: "" }),
  );
  const found = [...stdout.matchAll(/^\s*\d+\) ([0-9A-F]{40}) "(.+)"$/gm)];
  const wanted =
    values.sign === "none"
      ? undefined
      : found.find(([, , name]) =>
          values.sign ? name.includes(values.sign) : name.startsWith("Apple Development"),
        );
  // Without this, a release could end up with no real signature unnoticed.
  if (values.sign && values.sign !== "none" && !wanted)
    throw new Error(`There is no certificate named "${values.sign}" in the keychain.`);
  const inside = path.join(app, "Contents/Frameworks");
  const parts = [
    ...fs
      .readdirSync(inside)
      .filter((name) => /\.(?:framework|app)$/.test(name))
      .map((name) => path.join(inside, name)),
    app,
  ];
  const libraries = path.join(inside, "Electron Framework.framework/Versions/A");
  const loose = [
    ...fs
      .readdirSync(path.join(libraries, "Libraries"))
      .filter((name) => name.endsWith(".dylib"))
      .map((name) => path.join(libraries, "Libraries", name)),
    path.join(libraries, "Helpers/chrome_crashpad_handler"),
    path.join(libraries, "Helpers/app_shim_loader"),
    path.join(inside, "Squirrel.framework/Versions/A/Resources/ShipIt"),
  ].filter((file) => fs.existsSync(file));
  const isRelease = wanted?.[2].startsWith("Developer ID");
  const signAll = async (identity) => {
    // macOS asks the user before it lets codesign use the key. The timeout is there in case
    // nobody answers.
    for (const part of [...loose, ...parts])
      await run(
        "/usr/bin/codesign",
        [
          "--force",
          "--sign",
          identity,
          ...(identity === "-" ? [] : ["--options", "runtime"]),
          isRelease ? "--timestamp" : "--timestamp=none", // Apple only notarizes timestamped code
          "--entitlements",
          entitlements,
          part,
        ],
        { timeout: 45_000 },
      );
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app]);
  };
  if (wanted) {
    try {
      await signAll(wanted[1]);
      return isRelease ? `as ${wanted[2]}` : "with your development certificate";
    } catch (error) {
      if (values.sign) throw error;
      say(
        `Signing with your certificate did not work (${(error.stderr || error.message).trim().split("\n").at(-1)}), so it is signed for this computer only.`,
      );
    }
  }
  await signAll("-");
  return "for this computer only";
}

async function install(app) {
  const place = path.join("/Applications", `${NAME}.app`);
  if (fs.existsSync(place)) {
    const info = await run("/usr/bin/defaults", [
      "read",
      path.join(place, "Contents/Info"),
      "CFBundleIdentifier",
    ]).catch(() => ({ stdout: "" }));
    if (info.stdout.trim() !== ID) throw new Error(`${place} is a different app, so it was not replaced.`);
    const old = path.join(
      os.homedir(),
      ".Trash",
      `${NAME} ${new Date().toISOString().replace(/[:.]/g, "-")}.app`,
    );
    fs.renameSync(place, old);
    say("The version from before is in the Trash.");
  }
  await run("/usr/bin/ditto", [app, place]);
  // Registers the file type now, so that double-clicking a saved setup works right away.
  await run(
    "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister",
    ["-f", place],
  ).catch(() => {});
  return place;
}

fs.mkdirSync(OUT, { recursive: true });
say("Collecting the files…");
stage();
const picture = await icon();
say(`Packing for ${values.platform} ${values.arch}…`);
const [built] = await packager({
  dir: STAGE,
  out: OUT,
  name: NAME,
  platform: values.platform,
  arch: values.arch,
  overwrite: true,
  prune: false, // the staging folder has no dependencies to remove
  ignore: () => false, // the default drops all lockfiles, and the practice project has one
  asar: false, // helpers of the app run in a sandbox and must be able to read these files
  icon: picture,
  appBundleId: ID,
  appCategoryType: PLIST.LSApplicationCategoryType,
  appCopyright: "Apache 2.0. Not made or endorsed by OpenAI",
  extendInfo: PLIST,
  darwinDarkModeSupport: true,
  electronVersion: JSON.parse(fs.readFileSync(path.join(HERE, "node_modules/electron/package.json"), "utf8"))
    .version,
  win32metadata: { CompanyName: NAME, FileDescription: NAME, ProductName: NAME },
  quiet: true,
});
const packed = path.join(
  built,
  values.platform === "darwin" ? `${NAME}.app/Contents/Resources/app` : "resources/app",
);
const lost = fs
  .readdirSync(STAGE, { recursive: true })
  .filter((name) => path.basename(name) !== ".DS_Store" && !fs.existsSync(path.join(packed, name)));
if (lost.length) throw new Error(`These files did not get into the app: ${lost.join(", ")}`);
fs.rmSync(STAGE, { recursive: true, force: true });
closeDoors(
  path.join(
    built,
    {
      darwin: `${NAME}.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework`,
      win32: `${NAME}.exe`,
      linux: NAME,
    }[values.platform],
  ),
);
if (values.platform !== "darwin") {
  say(`Ready: ${built}`);
  process.exit();
}
const app = path.join(built, `${NAME}.app`);
// The licences of Electron and Chromium have to come with the app.
for (const name of ["LICENSE", "LICENSES.chromium.html"])
  fs.copyFileSync(path.join(built, name), path.join(app, "Contents/Resources", `electron-${name}`));
say("Signing…");
say(`Signed ${await sign(app)}.`);
const zipFile = path.join(OUT, `${NAME}-${version}-mac-${values.arch}.zip`);
async function zip() {
  fs.rmSync(zipFile, { force: true });
  await run("/usr/bin/ditto", ["-c", "-k", "--keepParent", app, zipFile]);
}
if (values.notarize) {
  await notarize();
  say("Notarized by Apple.");
}
say(`Ready: ${values.install ? await install(app) : app}`);
if (values.zip) {
  await zip();
  say(`To share: ${zipFile}`);
}

/** Has Apple check the app, and attaches the ticket so that it also opens offline. */
async function notarize() {
  const notarytool = async (...args) => {
    const { stdout } = await run("/usr/bin/xcrun", [
      "notarytool",
      ...args,
      "--keychain-profile",
      values.notarize,
      "--output-format",
      "json",
    ]).catch((error) => {
      throw new Error((error.stderr || error.stdout || error.message).trim());
    });
    return JSON.parse(stdout);
  };
  await zip();
  say("Waiting for Apple, usually a few minutes…");
  const { id, status } = await notarytool("submit", zipFile, "--wait");
  if (status !== "Accepted") {
    const { issues } = await notarytool("log", id);
    const list = (issues ?? []).map(({ path: file, message }) => `${file}: ${message}`).join("\n");
    throw new Error(`Apple did not accept it (${status}).\n${list}`);
  }
  await run("/usr/bin/xcrun", ["stapler", "staple", app]);
}
