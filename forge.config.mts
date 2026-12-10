import {
  readFileSync,
} from "node:fs";

import {
  createRequire,
} from "node:module";

import {
  resolve,
} from "node:path";

import {
  FuseV1Options,
  FuseVersion,
} from "@electron/fuses";

import {
  FusesPlugin,
} from "@electron-forge/plugin-fuses";

import {
  WebpackPlugin,
} from "@electron-forge/plugin-webpack";

import MiniCssExtractPlugin from "mini-css-extract-plugin";

import webpack from "webpack";

import type {
  ForgeConfig,
} from "@electron-forge/shared-types";

import type {
  Compiler,
  Configuration,
  RuleSetRule,
  WebpackPluginInstance,
} from "webpack";

// The kind of build we are making. Normally we want the build that we
// would distribute to users. There is one exception to this, which is
// the build against which we run the end-to-end tests.
//
// The idea is to exercise as close an approximation of the distributed
// application as we can. Currently the only concession we make for the
// tests is to leave the Node inspector enabled so that the test runner
// can attach to the main process of the packaged application.
//
const build = process.env["XI_BUILD"];

if (build === undefined)
  throw new Error ("XI_BUILD is not set");

if (build !== "release" && build !== "test")
  throw new Error (`invalid XI_BUILD value '${build}'`);

function
typescript (tsconfig: string): RuleSetRule
{
  // Note that esbuild is only responsible for translating TypeScript
  // to JavaScript. We still need to run tsc separately to establish
  // whether the code is valid according to the respective TypeScript
  // configuration (see tsconfig.base.json).
  //
  // The reason we need to pass the configuration here as well is that
  // some of its options affect the generated JavaScript. In particular,
  // we want the translation of the renderer's JSX to agree with what
  // tsc assumes when checking this code.
  //
  return {
    test:    /\.tsx?$/,
    exclude: /node_modules/,
    loader:  "esbuild-loader",
    options: {
      // The JavaScript engine for which we are generating code is the
      // one that comes with Electron (V8 from Chromium 156 as of
      // Electron 45). Note that this is the case for the main process
      // as well, regardless of which version of Node we are using to
      // build Xi.
      //
      // Since we distribute the engine together with the application,
      // we can make use of the language facilities available in this
      // particular version. There is little reason for esbuild to
      // emulate facilities provided by the engine itself.
      //
      // Note that this needs to be revisited when changing the version
      // of Electron in package.json.
      //
      target: "chrome156",
      tsconfig,
    },
  };
}

// Steam's public key, which steam-user's crypto (@doctormckay/steam-crypto)
// reads at load time from beside its own index.js. Bundled, that is beside
// our bundle, so we put a copy there.
//
class steam_key_plugin implements WebpackPluginInstance
{
  apply (c: Compiler): void
  {
    const file = createRequire (import.meta.url).resolve (
      "@doctormckay/steam-crypto/system.pem");

    c.hooks.thisCompilation.tap ("steam_key_plugin", (k) =>
    {
      k.hooks.processAssets.tap (
        {name:  "steam_key_plugin",
         stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL},
        () =>
        {
          k.emitAsset ("system.pem",
                       new webpack.sources.RawSource (readFileSync (file)));
        });
    });
  }
}

const main: Configuration = {
  entry:   "./xi/xi.ts",
  module:  {rules: [typescript ("tsconfig.main.json")]},
  resolve: {extensions: [".ts", "..."]},
  plugins: [
    new steam_key_plugin (),

    // steam-user loads its LZMA decoder with a require of a name it
    // computes, which webpack turns into a context that contains nothing.
    // Give that context the one name we provide (see the file).
    //
    new webpack.ContextReplacementPlugin (
      /steam-user[\\/]components$/,
      resolve ("xi"),
      {lzma: "./steam-user-lzma.ts"}),
  ],
};

const renderer: Configuration = {
  // By default the Forge webpack plugin uses eval-source-map when
  // building the renderer in development mode. The problem with this
  // arrangement is that the resulting JavaScript needs to be evaluated
  // at runtime, something we explicitly disallow in the renderer's
  // Content Security Policy.
  //
  // We could make an exception for the development build, but then
  // we could inadvertently introduce a dependency on this facility
  // somewhere in the renderer and only find out about it once we
  // package the application.
  //
  // For now we use ordinary source maps, which should be adequate
  // for an application of this size.
  //
  devtool: "source-map",

  // The renderer's stylesheet is extracted into a file of its own, which
  // the page links. The alternative, style-loader, injects style elements
  // at runtime, which the page's policy forbids along with inline styles,
  // and we would rather keep it that way.
  //
  module:  {rules: [
    typescript ("tsconfig.renderer.json"),
    {test: /\.css$/, use: [MiniCssExtractPlugin.loader, "css-loader"]},

    // The bundled font, which the stylesheet refers to, is a file of the
    // page's own.
    //
    {test: /\.woff2$/, type: "asset/resource"},
  ]},
  plugins: [new MiniCssExtractPlugin ({filename: "[name]/index.css"})],
  resolve: {extensions: [".ts", ".tsx", "..."]},
};

// This is the policy served by the webpack development server. Its
// counterpart for the packaged application is in xi/renderer/index.html,
// where we specify it using a meta element.
//
// We start by disallowing everything and make exceptions as the renderer
// comes to depend on particular browser facilities. For now all it needs
// is to be able to load the JavaScript and the stylesheet generated by
// webpack from the same origin.
//
// @@ It would be good to arrange for the two policies to come from the
//    same place. It is fairly easy to change one without realizing
//    that there is another copy here.
//
const csp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join ("; ");

const config: ForgeConfig = {
  packagerConfig: {
    // Note that the use of ASAR here is part of the arrangement with
    // the Electron executable (see the corresponding fuses below).
    // The executable will expect to find the application in app.asar
    // and, on platforms where Electron supports ASAR integrity
    // checking, will validate the archive as it reads from it.
    //
    asar: true,

    executableName: "xi",

    // The clients' images for the shortcuts and the Steam library, and
    // Xi's own icon for its desktop entry on Linux, which Xi reads from
    // resources/ at run time.
    //
    extraResource: ["assets/artwork", "assets/xi.png"],
  },
  plugins: [
    new WebpackPlugin ({
      mainConfig: main,
      renderer: {
        // This determines the webpack target for the renderer and needs
        // to agree with the web preferences we specify when creating the
        // window in xi/xi.ts.
        //
        nodeIntegration: false,
        config: renderer,
        entryPoints: [
          {
            // The name here is used by Forge to come up with the
            // MAIN_WINDOW_WEBPACK_ENTRY definition used in xi/xi.ts.
            //
            // This arrangement allows the main process to load the
            // page without having to know where webpack has put it
            // or whether it is being served by the development server.
            //
            name: "main_window",

            html: "./xi/renderer/index.html",
            js:   "./xi/renderer/index.tsx",

            // The script that exposes window.xi to the page. Forge builds
            // it for Electron's preload target and gives its path to the
            // main process as MAIN_WINDOW_PRELOAD_WEBPACK_ENTRY.
            //
            preload: {js: "./xi/preload.ts"},
          },
        ],
      },

      // Normally webpack-dev-server arranges for some of its own code
      // to run inside the page. Among other things, this code establishes
      // a connection back to the server over which it receives
      // notifications about changes to the application.
      //
      // Supporting this would require making exceptions in the page's
      // policy for facilities that the application itself has no use
      // for. For now it seems preferable to dispense with automatic
      // reloading and reload the page ourselves when necessary.
      //
      // Note that disabling the client does not prevent webpack from
      // watching the source files and rebuilding the renderer.
      //
      devContentSecurityPolicy: csp,
      devServer: {
        client:     false,
        hot:        false,
        liveReload: false,
      },
    }),

    // Electron has a number of facilities whose availability we can
    // control at packaging time by modifying what it calls fuses in
    // the executable.
    //
    // The distinction between doing this here and doing something
    // similar during application initialization is significant. Some
    // of these facilities come into play before Electron even gets
    // around to loading Xi's code.
    //
    // Note that these settings apply to the packaged executable. The
    // Electron executable we use during development still has its
    // original fuse settings.
    //
    new FusesPlugin ({
      version: FuseVersion.V1,
      strictlyRequireAllFuses: true,

      // There is normally nothing preventing someone from invoking an
      // Electron application as a Node executable by setting
      // ELECTRON_RUN_AS_NODE in its environment. Xi has no reason to
      // provide such a mode of operation.
      //
      // Note that child_process.fork() relies on this mechanism when
      // running under Electron. Should we need to run some of the
      // application's code in a separate process, we will need to
      // arrange for this differently (see utilityProcess).
      //
      [FuseV1Options.RunAsNode]: false,

      // Have Chromium encrypt the cookies it stores on disk using the
      // facilities provided by the operating system.
      //
      // Note that once Chromium has written encrypted cookies, we
      // cannot simply turn this off again and expect it to be able to
      // read the existing cookie store.
      //
      [FuseV1Options.EnableCookieEncryption]: true,

      // The environment in which the user happens to start Xi may
      // contain settings intended for some other Node application.
      // We don't want these to affect the initialization of the Node
      // instance embedded in Xi.
      //
      // In particular, NODE_OPTIONS can arrange for JavaScript code
      // to be loaded before our main process entry point is reached.
      //
      // Note that disabling this fuse makes Electron disregard
      // NODE_EXTRA_CA_CERTS as well.
      //
      [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,

      // This is the exception for the end-to-end tests mentioned
      // above. The test runner needs to attach to the main process
      // using the Node inspector in order to control the application.
      //
      // For the distributed application there is no reason to leave
      // this facility available to whoever starts the executable.
      //
      [FuseV1Options.EnableNodeCliInspectArguments]: build === "test",

      // Have Electron check the integrity of app.asar against the
      // information supplied by the packager. At the moment Electron
      // implements this checking on Windows and macOS.
      //
      // Note that enabling this check by itself would still leave
      // other ways for Electron to locate the application's code
      // (see below).
      //
      [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,

      // In the absence of app.asar, Electron would normally go on to
      // look for an unpacked application in the app subdirectory of
      // its resources directory and eventually for default_app.asar.
      //
      // We know where the application is supposed to be since we
      // package it ourselves. If it cannot be loaded from app.asar,
      // something is sufficiently wrong with the installation that
      // we want Electron to fail to start.
      //
      [FuseV1Options.OnlyLoadAppFromAsar]: true,

      // We currently use the V8 snapshot that comes with Electron
      // for both processes. Enabling this fuse would require us to
      // provide a separate snapshot for the main process.
      //
      [FuseV1Options.LoadBrowserProcessSpecificV8Snapshot]: false,

      // In the packaged application the renderer page is loaded
      // via the file protocol. Historically Electron has afforded
      // pages loaded this way considerably more privileges than
      // an ordinary browser would.
      //
      // @@ Do we actually depend on any of these privileges? It
      //    seems plausible that all we need at the moment is the
      //    ability to load the scripts generated by webpack. We
      //    should try disabling this and see whether the packaged
      //    application still works. Longer term we may want to
      //    serve the renderer via a protocol of our own.
      //
      [FuseV1Options.GrantFileProtocolExtraPrivileges]: true,

      [FuseV1Options.WasmTrapHandlers]: true,
    }),
  ],
};

export default config;
