// How Vesra is packaged into things people can download.
//
// A JavaScript config rather than the YAML it replaces, for one reason: whether
// the mac build is signed has to be decided at build time. Signing cannot be
// left permanently on, because without a certificate electron-builder would fail
// the build rather than skip it, and it cannot be left permanently off, because
// `identity: null` disables signing even when a certificate is present. It has to
// look at the environment, and YAML cannot.

const signing = Boolean(process.env.CSC_LINK || process.env.CSC_NAME);

module.exports = {
  appId: "com.rayhughes.vesra",
  productName: "Vesra",
  copyright: "Copyright 2026 Ray Hughes",

  directories: {
    output: "release",
    buildResources: "build",
  },

  // Named explicitly rather than by exclusion. The default is everything that is
  // not ignored, which in this repository means a populated database, the
  // markdown vault and the personal seeding scripts would all be shipped to
  // strangers.
  files: [
    "main.js",
    "preload.js",
    "app.js",
    // Loaded by index.html with a script tag, not required, so no require
    // walk finds it; tools/package_test.js follows the script tags instead.
    "timefmt.js",
    "memory-ui.js",
    "shell-ui.js",
    "polish-ui.js",
    "chrome-ui.js",
    "home-ui.js",
    "flow-ui.js",
    "tasks-ui.js",
    "sidebar-ui.js",
    "sessions-ui.js",
    "redesign.css",
    "ext-frame.js",
    "extensions-ui.js",
    "index.html",
    "db.js",
    "paths.js",
    "version.js",
    // The env helper (VESRA_ then legacy DELPHI_ names). Outside the archive too.
    "env.js",
    "vault.js",
    "oracle.js",
    "embeddings.js",
    // The pad grammar. Also in extraResources below, because the MCP server
    // needs a copy it can read from outside the archive.
    "pads.js",
    // These three arrived after this list was last touched and were missing from
    // it, which meant a packaged build had a main process requiring files that
    // were not in the archive. Nothing catches that at build time.
    "ai.js",
    "git.js",
    "terminal.js",
    "harness.js",
    // Sheets and Workbenches. Listed before the files exist, because a missing
    // entry here is not an error: electron-builder skips it without a word, and
    // the first anyone hears of it is a packaged app that cannot start.
    // tools/package_test.js is what checks this list against the main process's
    // requires, so a gap shows up in `npm test` rather than on someone's Mac.
    "agent/schema_later.js",
    "agent/launch.js",
    // Where the database is and which one it is. paths.js and db.js require
    // them inside the archive; the server and the CLI need them outside it.
    "agent/locate.js",
    "agent/identity.js",
    // The first-launch copy of the old Delphi data folder, and finding the old
    // install to offer removing it. Only the main process uses them.
    "agent/migrate_home.js",
    "agent/legacy_install.js",
    // Jobs: the rows the server writes and the dispatcher that runs them. The
    // server needs jobs.js outside the archive too (tools/after-pack.js).
    "agent/jobs.js",
    "agent/dispatch.js",
    // Which binary an agent may be started from. The dispatcher and the
    // server's second_opinion both ask it, so it is copied out as well.
    "agent/binaries.js",
    // Who made a change and when undo may reverse it. The stores under sheet/,
    // workbench/ and items/ require it, so it is copied out as well.
    "agent/audit.js",
    "sheet/",
    "workbench/",
    // Items across projects and flags: the store and the Oracle's evaluator,
    // shared with the server (tools/after-pack.js copies them out as well).
    "items/",
    // The memory bank's bundle store, shared with the server like items/.
    "memory/",
    // The extension host and the built-in extensions' manifests. Outside the
    // archive too (tools/after-pack.js), for the server and the command line.
    "src/extensions/",
    // Templates and specs `vesra setup` reads to write each IDE's registration.
    "connectors/",
    "schema.sql",
    "oracle.sql",
    "package.json",
    // The tray icons and the mark in the sidebar, needed while the app is
    // running. build/ is not in this list: that holds what the installer
    // consumes, and none of it is read after installation.
    "assets/",
  ],

  // The MCP server is launched by an editor using its own Node, and a plain Node
  // cannot read inside an asar archive. So it is copied out as an ordinary file
  // that something other than Electron can actually run.
  //
  // Only files the app itself never requires belong here. electron-builder
  // treats every extraResources source as excluded from app.asar, silently, so a
  // file listed here and in `files` ends up outside the archive and missing from
  // it. That is how 1.6.0 shipped a main process that died on require("./pads")
  // before it could open a window. The modules both sides need (pads.js, git.js,
  // harness.js, embeddings.js, agent/schema_later.js, agent/launch.js, agent/locate.js,
  // agent/identity.js, agent/jobs.js, agent/binaries.js, agent/audit.js, sheet/, workbench/, items/) are
  // copied out by tools/after-pack.js instead, from its OUTSIDE_TOO list, after
  // the archive is written. tools/package_test.js reads both lists and the real
  // archive, so neither half can go missing again without a test failing.
  //
  // The layout under Resources/ mirrors the checkout on purpose. The server and
  // the CLI find their modules by relative require (`../sheet/store`, `../git`,
  // `../agent/mcp_server.js`), so a require that works in a checkout works in an
  // installed build.
  extraResources: [
    { from: "agent/mcp_server.js", to: "agent/mcp_server.js" },
    { from: "agent/guard.py", to: "agent/guard.py" },
    // The server requires ./directives. It was left out of this list when that
    // file arrived, and every installed build since shipped a server that died
    // at its first require.
    { from: "agent/directives.js", to: "agent/directives.js" },
    // Ranking, snippets and budgets for the memory tools. Only the server needs it.
    { from: "agent/recall.js", to: "agent/recall.js" },
    // Second opinions: another agent's CLI, run read only. Only the server needs it.
    { from: "agent/second_opinion.js", to: "agent/second_opinion.js" },
    // The command line tool. Resources/bin/vesra spawns ../agent/mcp_server.js,
    // the same server an editor uses. tools/after-pack.js makes sure it is still
    // executable once it lands here.
    { from: "bin/vesra", to: "bin/vesra" },
    // The old command name, forwarding to bin/vesra (legacy: delphi, remove in 2.2).
    { from: "bin/delphi", to: "bin/delphi" },
  ],

  // No version in the filename, on purpose. It makes
  // github.com/Ray-Hughes/vesra/releases/latest/download/Vesra-mac-arm64.dmg a
  // permanent address, so the download page and the README never go stale and
  // never need editing on release day.
  artifactName: "${productName}-${os}-${arch}.${ext}",

  mac: {
    category: "public.app-category.productivity",
    icon: "build/icon.icns",
    darkModeSupport: true,
    // Both architectures as separate files rather than one universal binary. A
    // universal build is twice the download for every user so that neither has
    // to pick, and the download page can work out which one to offer.
    target: [
      { target: "dmg", arch: ["arm64", "x64"] },
      { target: "zip", arch: ["arm64", "x64"] },
    ],

    // With a certificate: sign properly, harden the runtime, and notarise, which
    // is what removes the Gatekeeper detour and is also the only way Squirrel
    // will ever install an update over this app.
    //
    // Without one: identity null, so electron-builder skips signing rather than
    // failing, and tools/after-pack.js applies an ad-hoc signature instead.
    // Apple Silicon refuses to start a binary carrying no signature at all.
    ...(signing
      ? {
          hardenedRuntime: true,
          gatekeeperAssess: false,
          entitlements: "build/entitlements.mac.plist",
          entitlementsInherit: "build/entitlements.mac.plist",
          notarize: true,
        }
      : { identity: null }),
  },

  dmg: {
    title: "Vesra",
    // Window layout of the drag-to-install panel. The Applications alias on the
    // right is the whole instruction, so it is the only other thing in the
    // window.
    contents: [
      { x: 138, y: 200, type: "file" },
      { x: 402, y: 200, type: "link", path: "/Applications" },
    ],
  },

  win: {
    icon: "build/icon.ico",
    target: [{ target: "nsis", arch: ["x64"] }],
  },

  nsis: {
    // A wizard rather than a one-click installer. One-click writes to Program
    // Files, which needs administrator rights, and a download that opens a UAC
    // prompt with a publisher of "Unknown" is where most people stop.
    oneClick: false,
    perMachine: false,
    // A new installer identity (from the appId), so Vesra installs beside an
    // existing Delphi rather than over it, and each can be uninstalled alone.
    // Uninstalling never deletes the data folder.
    deleteAppDataOnUninstall: false,
    allowToChangeInstallationDirectory: true,
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: "Vesra",
    artifactName: "${productName}-Setup.exe",
  },

  // Ad-hoc signs the mac build when there is no certificate. Without it an
  // unsigned app will not launch at all on Apple Silicon, quarantine or no
  // quarantine. It stands down as soon as CSC_LINK is set.
  afterPack: "./tools/after-pack.js",

  publish: [
    {
      provider: "github",
      owner: "Ray-Hughes",
      repo: "vesra",
      // Published outright rather than left as a draft, which is the default.
      // The download page and the README link to /releases/latest/download/, and
      // a draft is not "latest": it is invisible to everyone without push
      // access, so every download link on the site stays broken until someone
      // remembers to press publish. Pushing a version tag is already the
      // deliberate step.
      releaseType: "release",
    },
  ],
};
