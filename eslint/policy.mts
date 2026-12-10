// A part of the source tree for which we want to enforce a particular
// dependency rule. Normally this is a directory together with all the
// files underneath it, though in some cases we may want to treat an
// individual file specially (see contract below).
//
// We distinguish between the two cases by the presence of a trailing
// slash in the path. If a file belongs to more than one such part of
// the source tree, then we use the zone with the longest matching path.
//
// The idea here is that we should be able to carve out a portion of
// an existing zone without having to describe the rest of the zone
// in terms of what is left in it. For example, adding a zone for a
// file in an existing directory zone has no effect on how we treat
// the other files in that directory.
//
export interface zone
{
  readonly name: string;
  readonly path: string;

  // The TypeScript configuration that we use to resolve imports in
  // this zone.
  //
  // Note that the same module specifier in the same file could resolve
  // to different modules depending on the configuration. So we want
  // to perform the resolution in the context in which we normally
  // check the code in this zone.
  //
  readonly tsconfig: string;

  // The names of the zones from which we allow imports. Note that a
  // zone is treated just like any other zone as far as imports from
  // within it are concerned. That is, if we want to allow its files
  // to import each other, then we have to list the zone itself here.
  //
  // There are cases where the code in one zone needs to refer to a
  // type declared in another zone but we don't want it to acquire a
  // runtime dependency on that zone.
  //
  // For such dependencies we require the use of import type (or
  // export type in the case of a re-export). This way the nature of
  // the dependency is apparent from the source and doesn't depend
  // on what TypeScript happens to make of the imported name.
  //
  readonly imports:      readonly string[];
  readonly type_imports: readonly string[];

  // The names of the third-party packages that we allow the code in
  // this zone to import.
  //
  // In some parts of the application there is little to be gained
  // from having to amend the policy every time we start using another
  // package. For such zones we allow '*' to mean any package that
  // hasn't been reserved by the policy (see below).
  //
  readonly packages: readonly string[];

  // Whether the code in this zone may make use of Node's built-in
  // modules. We treat these separately from third-party packages
  // since permitting the latter needn't imply that the code can
  // make assumptions about running in a Node environment.
  //
  readonly builtins: boolean;

  // Whether we allow the use of import() in this zone.
  //
  // Note that this only controls whether we can arrange for a module
  // to be loaded at runtime. Which modules we can load this way is
  // still subject to the rest of the dependency rule for this zone.
  //
  readonly dynamic: boolean;
}

export interface policy
{
  // The directory underneath which we enforce this policy.
  //
  // Any file to which the rule is applied and which resides underneath
  // this directory must belong to a zone. The idea is that when we
  // introduce another part of the application, we should at the same
  // time establish what that part is allowed to depend on.
  //
  // There may be other code in the repository that is subject to a
  // different set of rules (the tests, for example). As far as this
  // policy is concerned, we leave any such code alone.
  //
  readonly root: string;

  // There are some packages that warrant special treatment in that
  // we want to know exactly which parts of the application depend
  // on them.
  //
  // For such a package we don't consider the presence of '*' in a
  // zone's packages member sufficient. The package must be listed
  // there by name. This way introducing a dependency on it in an
  // otherwise unrestricted zone still involves a change to the
  // policy.
  //
  readonly reserved: readonly string[];

  // The zones into which we have divided the part of the source tree
  // covered by this policy. We require each zone to have a distinct
  // name and path.
  //
  // Note that the order in which we list the zones is immaterial since
  // we use the longest matching path to determine which zone a file
  // belongs to. In particular, we don't need to list a zone corresponding
  // to an individual file before the zone corresponding to its
  // containing directory.
  //
  readonly zones: readonly zone[];
}

// The dependency rules for Xi (see design 2).
//
// Note that what we describe here are the dependencies that the code
// in each part of the application may establish directly. For example,
// the fact that the core may import some code from shared doesn't
// give the core's users access to shared unless we have made provisions
// for this in their respective zones.
//
export const xi: policy = {
  root: "xi/",

  // The idea here is to confine the knowledge of what we are running under
  // to the code that puts the application together (xi.ts) and the code
  // that provides the renderer with its interface to the main process
  // (the preload script). If, for example, we need some functionality
  // from Electron in one of the services, then we should be able to
  // express what we need in the service's interface and have xi.ts
  // provide the implementation.
  //
  // We make a similar arrangement for steam-user and velopack. In the
  // case of velopack there is another reason for keeping the import in
  // xi.ts: importing the package causes its native module to be loaded.
  // This is something we can only do under Electron's version of Node
  // (see also the discussion of the Node versions in .npmrc).
  //
  // Note that several of the zones below permit imports from arbitrary
  // third-party packages. So simply omitting these packages from the
  // imports permitted in a zone would not have the desired effect. We
  // need to exclude them from this general permission and then allow
  // their use where we expect to see them.
  //
  reserved: ["electron", "steam-user", "velopack"],

  zones: [
    // This code is intended to be usable in both processes without
    // either process having to make any special arrangements for it.
    // In particular, the code here should be able to get by with
    // what is provided by the JavaScript language itself.
    //
    // For now we don't have any third-party dependencies here.
    // If we find ourselves needing one, then we will probably want
    // to establish that the package itself can be used in both
    // environments before adding it to the list below. We can't
    // necessarily tell this from the fact that its declarations
    // typecheck with tsconfig.shared.json.
    //
    {
      name:         "shared",
      path:         "xi/shared/",
      tsconfig:     "tsconfig.shared.json",
      imports:      ["shared"],
      type_imports: [],
      packages:     [],
      builtins:     false,
      dynamic:      false,
    },

    // We should be able to use the core without having to instantiate
    // any of the concrete implementations that we normally use when
    // running Xi. For example, it should be possible to exercise a
    // part of the core in a test by providing it with an implementation
    // of the relevant interface that is convenient for the test.
    //
    // If the core needs something done that involves interacting with
    // the underlying system, then we should arrange for this to be
    // done on its behalf through one of the interfaces declared in
    // contract.ts.
    //
    // For much the same reason we don't allow the core to use Node's
    // facilities directly. A use of one of these facilities may be
    // quite innocuous in itself, but it could preclude us from using
    // that part of the core in a context in which we have no suitable
    // implementation of the facility.
    //
    {
      name:         "core",
      path:         "xi/main/core/",
      tsconfig:     "tsconfig.main.json",
      imports:      ["core", "contract", "shared"],
      type_imports: [],
      packages:     [],
      builtins:     false,
      dynamic:      false,
    },

    // Note that we make a separate zone for contract.ts even though
    // the file resides in core/. The reason for this arrangement is
    // that the code implementing an interface declared here should
    // have no need to know about the code that will eventually make
    // use of its implementation.
    //
    // It is possible to inadvertently defeat this arrangement by
    // having an interface refer to a type declared elsewhere in the
    // core. We would then have to allow the implementation of the
    // interface to depend on the core in order for it to be able to
    // refer to this type.
    //
    // So we place a restriction on contract.ts itself. Any type
    // needed on both sides of an interface can for now be declared
    // in contract.ts. If the type is of more general utility (for
    // example, if we need to refer to it from the renderer), then
    // shared may be a more appropriate place for it.
    //
    // @@ If contract.ts grows to the point where we need to split
    //    it up, we will probably want to make this a directory zone
    //    with the same restrictions.
    //
    {
      name:         "contract",
      path:         "xi/main/core/contract.ts",
      tsconfig:     "tsconfig.main.json",
      imports:      ["shared"],
      type_imports: [],
      packages:     [],
      builtins:     false,
      dynamic:      false,
    },

    // The code here deals with executing the application in terms
    // of the abstractions provided by the core. As far as this code
    // is concerned, the implementations of the interfaces involved
    // have already been supplied by whoever has put the application
    // together.
    //
    // So we subject the runtime to much the same restrictions as
    // the core. In particular, if the runtime needs some facility
    // provided by the environment in which we are running, then
    // presumably we should arrange for the facility to be supplied
    // to it through an interface.
    //
    // Otherwise we could quite easily end up with a core that is
    // usable independently of its concrete implementations but
    // without being able to execute it independently of them.
    //
    {
      name:         "runtime",
      path:         "xi/main/runtime/",
      tsconfig:     "tsconfig.main.json",
      imports:      ["runtime", "core", "contract", "shared"],
      type_imports: [],
      packages:     [],
      builtins:     false,
      dynamic:      false,
    },

    // The implementations of the operations need access to the
    // interfaces they implement. In particular, there should be
    // nothing here that depends on how the core goes about invoking
    // an operation.
    //
    // Note that for now we only allow a type dependency on contract.
    // We expect the declarations there to be sufficient to describe
    // what an implementation of an operation is expected to do.
    //
    // If we find ourselves wanting to use something from contract
    // at runtime, then we should probably establish whether this
    // something is really part of the contract or is a piece of
    // functionality that we happen to need in more than one part
    // of the application.
    //
    // The implementations themselves are free to make use of Node.
    // For now there is little reason to restrict which third-party
    // packages we can use to implement an operation (with the
    // exception of the packages reserved above).
    //
    {
      name:         "operations",
      path:         "xi/main/operations/",
      tsconfig:     "tsconfig.main.json",
      imports:      ["operations", "platform", "shared"],
      type_imports: ["contract"],
      packages:     ["*"],
      builtins:     true,
      dynamic:      true,
    },

    // Much the same arrangement as for operations.
    //
    // Note that we don't allow the implementations of operations
    // to depend on the implementations of services (and vice versa).
    // In particular, an operation that needs to make use of a
    // service should be able to express this need in terms of the
    // corresponding interface in contract.ts.
    //
    // The question of which implementation of the service to use
    // is then dealt with in xi.ts when we instantiate the operation.
    // This way we can supply a different implementation of the
    // service without having to make any changes to the operation.
    //
    {
      name:         "services",
      path:         "xi/main/services/",
      tsconfig:     "tsconfig.main.json",
      imports:      ["services", "platform", "shared"],
      type_imports: ["contract"],
      packages:     ["*"],
      builtins:     true,
      dynamic:      true,
    },

    // The idea behind platform/ is to have a place for the code
    // dealing with the underlying system that is of more general
    // utility than a particular implementation of an operation or
    // service.
    //
    // As far as such code is concerned, Xi should be just one of
    // its potential users. For example, if we were to take a piece
    // of this code and use it in another Node application, then
    // there should be no need to bring along any of the machinery
    // involved in running Xi.
    //
    // This is why we don't allow a dependency on contract here.
    // If a piece of platform code needs to know about an interface
    // specific to Xi, then presumably some of what it does belongs
    // in the implementation of that interface.
    //
    // Note that for now we don't allow a dependency on Electron
    // here either. We should be able to exercise this code outside
    // of an Electron application.
    //
    {
      name:         "platform",
      path:         "xi/main/platform/",
      tsconfig:     "tsconfig.main.json",
      imports:      ["platform", "shared"],
      type_imports: [],
      packages:     ["*"],
      builtins:     true,
      dynamic:      true,
    },

    // The runtime's run (), which sends each request to its operation
    // and gives back its result. It is the one operation module that
    // sees the machine's requests and results, as types, since that
    // is what it translates between.
    //
    {
      name:         "run",
      path:         "xi/main/operations/run.ts",
      tsconfig:     "tsconfig.main.json",
      imports:      ["operations", "shared", "contract"],
      type_imports: ["core"],
      packages:     [],
      builtins:     false,
      dynamic:      false,
    },

    // The main process's end of the channel to the renderer. It
    // decodes what the page sends and hands the machine its events, so
    // it sees the machine's event type, but nothing of the machine
    // itself, and nothing of Electron, whose IPC the composition root
    // adapts to it.
    //
    {
      name:         "ipc",
      path:         "xi/main/ipc/",
      tsconfig:     "tsconfig.main.json",
      imports:      ["ipc", "shared"],
      type_imports: ["core", "contract"],
      packages:     [],
      builtins:     false,
      dynamic:      false,
    },

    // The LZMA decoder that the bundle gives steam-user in place of the
    // one it can't find (see the file).
    //
    {
      name:         "steam-user-lzma",
      path:         "xi/steam-user-lzma.ts",
      tsconfig:     "tsconfig.main.json",
      imports:      [],
      type_imports: [],
      packages:     ["lzma"],
      builtins:     false,
      dynamic:      false,
    },

    // The steam-user declarations, which import nothing.
    //
    {
      name:         "steam-user",
      path:         "xi/steam-user.d.ts",
      tsconfig:     "tsconfig.main.json",
      imports:      [],
      type_imports: [],
      packages:     [],
      builtins:     false,
      dynamic:      false,
    },

    // The preload script, which runs in the page's process with access
    // to Electron's IPC and exposes the page's only way to the main
    // process. It needs Electron, which is why it is a zone of its own
    // and not part of the renderer's.
    //
    {
      name:         "preload",
      path:         "xi/preload.ts",
      tsconfig:     "tsconfig.main.json",
      imports:      ["shared"],
      type_imports: [],
      packages:     ["electron"],
      builtins:     false,
      dynamic:      false,
    },

    // As far as the renderer code is concerned, the environment in
    // which it runs should be much the same as that of an ordinary
    // web application.
    //
    // Whatever functionality the renderer needs from the main
    // process should be made available to it through the interface
    // exposed by the preload script. The extent of this interface
    // is something we want to have explicit control over.
    //
    // Note that we don't allow the renderer to import types from
    // the main process either. If the renderer needs to refer to
    // a type from the main process, then chances are that this
    // type describes something that is passed between the two
    // processes and should be declared in shared.
    //
    // For now the number of third-party packages we need here is
    // sufficiently small that we can list them explicitly. If this
    // becomes too onerous, then we can revisit this arrangement.
    //
    {
      name:         "renderer",
      path:         "xi/renderer/",
      tsconfig:     "tsconfig.renderer.json",
      imports:      ["renderer", "shared"],
      type_imports: [],
      packages:     ["gsap", "react", "react-dom"],
      builtins:     false,
      dynamic:      true,
    },

    // The implementations of the Steam services that we use when running
    // the end-to-end tests. The idea is to exercise as much of Xi as we
    // can with the actual implementation, substituting only the parts
    // that would otherwise require us to talk to Steam.
    //
    // Note that from the point of view of the rest of the application,
    // these are implementations of the same service interfaces that we
    // use in a normal build. There should be no need for the code using
    // these services to know which implementation it was given.
    //
    // The only place where we make this distinction is the composition
    // root, where we arrange for these implementations to be loaded
    // conditional on XI_TEST. We want to keep it this way so that none
    // of this code makes its way into the release bundle.
    //
    {
      name:         "testing",
      path:         "xi/testing/",
      tsconfig:     "tsconfig.main.json",
      imports:      [],
      type_imports: ["services"],
      packages:     [],
      builtins:     true,
      dynamic:      false,
    },

    // The composition root of Xi. This is where we instantiate the
    // concrete implementations of the various interfaces and arrange
    // for them to work together in the context of an Electron
    // application.
    //
    // Naturally, doing this requires access to much of the code
    // whose dependencies we have gone to some lengths to restrict
    // above. It is here that we establish the dependencies that
    // exist between the various parts of a running application.
    //
    // Note that we deliberately make this a single-file zone.
    // Eventually some of the code in xi.ts may grow to the point
    // where we want to factor it out into a separate file.
    //
    // When doing so we should establish which part of the application
    // the code in question actually belongs to. Chances are that it
    // only needs a small subset of the dependencies available to it
    // here. Placing it in the corresponding zone would allow us to
    // enforce this.
    //
    // We may at some point have enough code concerned with putting
    // the application together to warrant a directory zone here.
    // For now a single file seems sufficient.
    //
    {
      name:     "root",
      path:     "xi/xi.ts",
      tsconfig: "tsconfig.main.json",
      imports:  [
        "core",
        "contract",
        "runtime",
        "ipc",
        "run",
        "operations",
        "services",
        "platform",
        "shared",
        "testing",
      ],
      type_imports: [],
      packages:     ["*", "electron", "steam-user", "velopack"],
      builtins:     true,
      dynamic:      true,
    },
  ],
};
