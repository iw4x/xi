import {
  readFileSync,
} from "node:fs";

import {
  createRequire,
} from "node:module";

import {
  basename,
  dirname,
  join,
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

// Velopack comes with a native module for each of the platforms it supports
// (see lib/native/ in the installed package). Which of these modules gets
// loaded is decided at runtime by lib/load.js.
//
// This presents a bit of a problem for us since webpack cannot incorporate
// the native module into the bundle the way it does with JavaScript modules.
// What we are going to do is arrange for the native module to be placed next
// to the resulting bundle and have the corresponding require() in load.js
// resolve to this location at runtime (see externalize_velopack() below).
//
// Note that we only need to consider the platform on which we are running
// webpack since we currently build the application on the platform on which
// it is going to run.
//
// @@ If we ever start cross-packaging, we will need to get the platform and
//    architecture from the packaging configuration.
//
const velopack_modules: Readonly<Record<string, string>> = {
  "linux-x64": "velopack_nodeffi_linux_x64_gnu.node",
  "win32-x64": "velopack_nodeffi_win_x64_msvc.node",
};

function
velopack_module (): string
{
  const n = velopack_modules[`${process.platform}-${process.arch}`];

  // If we get here on a platform for which we don't know the name of the
  // native module, then there is little point in proceeding with the build.
  // We would end up with an application which cannot load Velopack.
  //
  if (n === undefined)
    throw new Error (`no velopack module for ${process.platform}-` +
                     process.arch);

  return n;
}

class velopack_plugin implements WebpackPluginInstance
{
  apply (c: Compiler): void
  {
    const n = velopack_module ();

    // Find the native module in the same installation of Velopack that we
    // resolve from this configuration file. Note that resolve("velopack")
    // gives us the path to its entry point in lib/, which is also where
    // load.js looks for the native/ subdirectory.
    //
    // This way we don't have to make any assumptions about where npm has
    // installed the package relative to the project directory.
    //
    const file = join (
      dirname (createRequire (import.meta.url).resolve ("velopack")),
      "native",
      n);

    c.hooks.thisCompilation.tap ("velopack_plugin", (k) =>
    {
      k.hooks.processAssets.tap (
        {name:  "velopack_plugin",
         stage: webpack.Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL},
        () =>
        {
          // From webpack's point of view this is simply another file that
          // needs to appear in the output directory. In particular, there
          // is nothing for webpack to do with its contents.
          //
          // We add it as an asset of the compilation so that it gets written
          // out together with the bundle. Note that we do this for every
          // compilation (which is of interest when running in watch mode).
          //
          // The name under which we emit it here must agree with the path
          // we substitute for the original require() in load.js (see
          // externalize_velopack()).
          //
          k.emitAsset (n, new webpack.sources.RawSource (readFileSync (file)));
        });
    });
  }
}

// Arrange for the require() calls in Velopack that load native modules to
// be made by Node at runtime. See velopack_plugin above for how the module
// itself ends up in the output directory.
//
function
externalize_velopack (
  d: {readonly context?: string; readonly request?: string},
  done: (e?: Error | null, r?: string) => void): void
{
  const r = d.request;

  // We are only interested in requests for native modules made from
  // Velopack's lib/ directory. Note that the context is a filesystem path
  // and can contain either kind of directory separator depending on where
  // we are building. The request, on the other hand, is the path as it is
  // spelled in the JavaScript source.
  //
  // We could presumably check that the request is for the module returned
  // by velopack_module(). The problem with doing that is that webpack sees
  // the require() calls for the other platforms as well and would then try
  // to process the corresponding native modules.
  //
  // So we externalize all of them with the knowledge that at runtime
  // load.js will only try to load the one for the platform it is running
  // on. This is why we can get away with emitting just one of these files
  // in velopack_plugin.
  //
  // Note that we strip the native/ part of the path since we have arranged
  // for the file to be next to the bundle. The commonjs external type tells
  // webpack to generate a require() of the resulting path.
  //
  if (r !== undefined &&
      d.context !== undefined &&
      /[\\/]velopack[\\/]lib$/.test (d.context) &&
      /^\.\/native\/velopack_nodeffi_[a-z0-9_]+\.node$/.test (r))
    done (null, `commonjs ./${basename (r)}`);
  else
    done ();
}

const main: Configuration = {
  entry:     "./xi/xi.ts",
  externals: [externalize_velopack],
  module:    {rules: [typescript ("tsconfig.main.json")]},
  resolve:   {extensions: [".ts", "..."]},
  plugins:   [
    new steam_key_plugin (),
    new velopack_plugin (),

    // Make the kind of build we are doing known to the application
    // at compile time. We use XI_TEST in the composition root to
    // arrange for the end-to-end tests to run without having to
    // interact with the actual services.
    //
    // Note that we want webpack to be able to see that the code
    // conditional on XI_TEST is unreachable in a release build.
    // The idea is that the references to the test implementations
    // go away along with the code that would have instantiated them,
    // leaving webpack free to omit the implementations themselves
    // from the resulting bundle.
    //
    new webpack.DefinePlugin ({XI_TEST: JSON.stringify (build === "test")}),

    // steam-user loads its LZMA decoder with a require of a name it
    // computes, which webpack turns into a context that contains nothing.
    // Give that context the one name we provide (see the file).
    //
    // There is a similar situation in components/cdn.js where the name of
    // the module to require is derived from the protocol of the URL from
    // which we are about to download a depot manifest.
    //
    // Note that webpack does not know which protocol we will encounter at
    // runtime. So we need to make both names available in the context that
    // webpack generates for the require() calls in this directory.
    //
    // Without this, we get an application that builds and runs fine up
    // until the point where steam-user tries to download a manifest, at
    // which point we get "Cannot find module 'https'" despite the module
    // being available in Node.
    //
    new webpack.ContextReplacementPlugin (
      /steam-user[\\/]components$/,
      resolve ("xi"),
      {lzma:  "./steam-user-lzma.ts",
       http:  "node:http",
       https: "node:https"}),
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
    // The fact that we package the application as an ASAR archive is part
    // of the arrangement with the Electron executable (see the fuses we
    // configure below). Namely, we configure the executable to look for
    // the application in app.asar and, on platforms where Electron
    // implements ASAR integrity checking, to verify the contents of the
    // archive as they are read.
    //
    // There is one complication here having to do with native modules.
    // Loading such a module eventually involves passing its filesystem
    // path to the operating system's dynamic loader, which naturally
    // knows nothing about ASAR archives.
    //
    // Electron has provisions for dealing with this: we can have certain
    // files stored outside the archive, under app.asar.unpacked, and
    // Electron will arrange for accesses to these files to go there.
    // As far as the code doing the require() is concerned, the file is
    // still in its original location.
    //
    // So we use this facility for the native modules (currently just
    // the one that we copy from Velopack, see velopack_plugin).
    //
    asar: {unpack: "*.node"},

    executableName: "xi",

    // The path to the icon without the platform-specific extension,
    // which the packager adds for us (so on Windows this ends up being
    // assets/xi.ico).
    //
    // Note that on Linux there is no notion of an icon associated with
    // the executable itself. The icon that the user sees when launching
    // Xi is specified in the desktop entry installed for the application.
    //
    icon: "assets/xi",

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
