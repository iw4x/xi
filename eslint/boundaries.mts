import {
  realpathSync,
} from "node:fs";

import {
  isBuiltin,
} from "node:module";

import node_path from "node:path";

import {
  AST_NODE_TYPES,
  ESLintUtils,
} from "@typescript-eslint/utils";

import ts from "typescript";

import type {
  CompatiblePlugin,
} from "typescript-eslint";

import type {
  PlatformPath,
} from "node:path";

import type {
  TSESLint,
  TSESTree,
} from "@typescript-eslint/utils";

import type {
  policy,
  zone,
} from "./policy.mts";

type message =
  | "computed"
  | "commonjs"
  | "denied"
  | "dynamic"
  | "linked"
  | "resolution_mode"
  | "type_only"
  | "unknown_zone"
  | "unresolved";

// What an import resolves to as far as the dependency policy is
// concerned. Note that a file in the repository need not belong to
// any of the zones.
//
type dependency =
  | {kind: "builtin"; name: string}
  | {kind: "package"; name: string}
  | {kind: "file";    path: string; zone: zone | undefined}
  | {kind: "outside"; path: string}
  | {kind: "unresolved"};

// Split a path into its components. Note that TypeScript gives us paths
// with '/' as the separator even on Windows, so we normalize the path
// first.
//
function
split_path (f: string, pm: PlatformPath): string[]
{
  return pm.normalize (f).split (pm.sep);
}

// Return the path of p relative to root or undefined if p does not
// denote something underneath root. The resulting path is suitable
// for looking up in the dependency policy.
//
function
inside (root: string,
        p: string,
        pm: PlatformPath = node_path): string | undefined
{
  const r = pm.relative (root, p);

  // On Windows, relative() can return an absolute path if the two paths
  // are on different drives. We need to account for this in addition
  // to the usual case of having to go up a directory.
  //
  if (r === ""                    ||
      r === ".."                  ||
      r.startsWith (`..${pm.sep}`) ||
      pm.isAbsolute (r))
    return undefined;

  // All the paths in the policy are relative to the repository root
  // and use '/' as the directory separator, regardless of the platform
  // on which we happen to be running ESLint.
  //
  return split_path (r, pm).join ("/");
}

function
missing (e: unknown): boolean
{
  return e instanceof Error && "code" in e && e.code === "ENOENT";
}

// Return the path with symbolic links resolved. Note that ESLint can be
// asked to lint text under a filename that doesn't exist, in which case
// we resolve the existing portion of the path.
//
function
canonical (p: string): string
{
  try
  {
    return realpathSync (p);
  }
  catch (e)
  {
    if (!missing (e))
      throw e;

    const d = node_path.dirname (p);

    if (d === p)
      throw e;

    return node_path.join (canonical (d), node_path.basename (p));
  }
}

// Return the path of the file in the repository as it is named, which is
// relative to its closest directory that resolves to the root (the root
// itself, and a link to it), and undefined if there is none.
//
function
named_path (top: string, f: string): string | undefined
{
  for (let d = node_path.dirname (f);; d = node_path.dirname (d))
  {
    let r: string | undefined;

    try
    {
      r = realpathSync (d);
    }
    catch (e)
    {
      if (!missing (e))
        throw e;
    }

    if (r === top)
      return split_path (node_path.relative (d, f), node_path).join ("/");

    if (node_path.dirname (d) === d)
      return undefined;
  }
}

function
key_name (k: TSESTree.Identifier | TSESTree.StringLiteral): string
{
  return k.type === AST_NODE_TYPES.Identifier ? k.name : k.value;
}

// Return true if the import attributes override the resolution mode.
//
function
overrides_mode (as: readonly TSESTree.ImportAttribute[]): boolean
{
  return as.some ((a) => key_name (a.key) === "resolution-mode");
}

// As above but for the options of an import type expression, which carry
// the attributes in their with property.
//
function
overrides_type_mode (o: TSESTree.ObjectExpression | null): boolean
{
  if (o === null)
    return false;

  return o.properties.some ((w) =>
    w.type === AST_NODE_TYPES.Property                      &&
    w.value.type === AST_NODE_TYPES.ObjectExpression        &&
    w.value.properties.some ((a) =>
      a.type === AST_NODE_TYPES.Property                    &&
      ((a.key.type === AST_NODE_TYPES.Identifier &&
        a.key.name === "resolution-mode")                   ||
       (a.key.type === AST_NODE_TYPES.Literal &&
        a.key.value === "resolution-mode"))));
}

function
find_zone (p: policy, path: string): zone | undefined
{
  let r: zone | undefined;

  // A path ending in '/' describes the contents of a directory.
  // Otherwise it describes an individual file.
  //
  // Note that we allow a zone to be defined within another zone (for
  // example, a file within a directory). In this case the more
  // specific of the two applies.
  //
  for (const z of p.zones)
  {
    const m = z.path.endsWith ("/")
      ? path.startsWith (z.path)
      : path === z.path;

    if (m && (r === undefined || z.path.length > r.path.length))
      r = z;
  }

  return r;
}

// Return the name under which a package is known to the dependency
// policy.
//
// TypeScript may resolve an import of a package to a declaration file
// that is provided by a separate @types package. As far as the policy
// is concerned, this is still a dependency on the original package.
//
function
package_name (n: string): string
{
  if (!n.startsWith ("@types/"))
    return n;

  const s = n.slice ("@types/".length);
  const i = s.indexOf ("__");

  // For scoped packages, DefinitelyTyped encodes the scope in the
  // package name (for example, @types/a__b describes @a/b).
  //
  return i === -1 ? s : `@${s.slice (0, i)}/${s.slice (i + 2)}`;
}

// Try to determine the name of the package containing a file from the
// path of the file. This is a fallback for cases where the TypeScript
// resolver doesn't give us a package id.
//
// Note that this assumes npm's installation layout, where the directory
// under node_modules is the package. Workspaces and packages linked into
// node_modules may not follow it. Xi uses no workspaces, and classify()
// names the packages it links from vendor/ itself.
//
function
package_path_name (f: string,
                   pm: PlatformPath = node_path): string | undefined
{
  const s = split_path (f, pm);

  // Note that there can be more than one node_modules directory in the
  // path if a package has its own copy of one of its dependencies. We
  // are interested in the innermost one since it is this directory that
  // contains the package to which the resolved file belongs.
  //
  const i = s.lastIndexOf ("node_modules");

  if (i === -1 || i + 1 >= s.length)
    return undefined;

  const n = s[i + 1];
  const m = s[i + 2];

  if (n === undefined)
    return undefined;

  return n.startsWith ("@") && m !== undefined ? `${n}/${m}` : n;
}

function
make_boundaries (root: string,
                 p: policy): TSESLint.RuleModule<message>
{
  // We will be resolving symbolic links in the paths returned by the
  // TypeScript resolver (see classify() below). So make sure we use
  // the corresponding form of the repository root when deciding
  // whether a resolved file belongs to the repository.
  //
  const top = realpathSync (root);

  // The configuration is normally shared by quite a few files, possibly
  // belonging to different zones. There is little point in reading and
  // parsing it every time we have to resolve an import.
  //
  // For now we assume that the configuration files remain unchanged
  // for the lifetime of the rule.
  //
  const options = new Map<string, ts.CompilerOptions> ();

  function
  compiler_options (tsconfig: string): ts.CompilerOptions
  {
    let r = options.get (tsconfig);

    if (r === undefined)
    {
      // Read the configuration the same way TypeScript would when
      // compiling the project. In particular, some of the options that
      // affect module resolution may come from a configuration that
      // this one extends.
      //
      // Since all we need here is module resolution, there is no need
      // to construct a TypeScript program.
      //
      const c = ts.getParsedCommandLineOfConfigFile (
        node_path.join (top, tsconfig),
        {},
        {
          ...ts.sys,

          // A failure to read the configuration is a problem with the
          // setup of the rule. There is little we can tell the author
          // of the file being linted about their imports in this case,
          // so let the lint invocation fail.
          //
          onUnRecoverableConfigFileDiagnostic: (d) =>
          {
            throw new Error (
              ts.flattenDiagnosticMessageText (d.messageText, "\n"));
          },
        });

      if (c === undefined)
        throw new Error (`unable to read ${tsconfig}`);

      // Note that TypeScript can return compiler options along with
      // diagnostics from parsing the configuration. Bail out if there
      // are any since we may be missing some of the options that affect
      // module resolution. The type check validates the rest.
      //
      if (c.errors.length !== 0)
      {
        const m = c.errors.map (
          (d) => ts.flattenDiagnosticMessageText (d.messageText, "\n"));

        throw new Error (`invalid ${tsconfig}: ${m.join ("; ")}`);
      }

      r = c.options;
      options.set (tsconfig, r);
    }

    return r;
  }

  // Classify the dependency introduced by an import of s from file
  // (which belongs to zone z).
  //
  // We do this separately from checking whether the dependency is
  // permitted. The result of this function should be independent of
  // what z is allowed to import (its TypeScript configuration being
  // the only thing we need from it).
  //
  function
  classify (z: zone, file: string, s: string): dependency
  {
    // Deal with Node's built-in modules before attempting TypeScript
    // module resolution. Their declarations may be supplied as part
    // of @types/node and, in some cases, the module itself may only
    // exist as far as Node is concerned.
    //
    // In particular, an import of 'fs' and an import of 'node:fs' should
    // have the same meaning as far as the policy is concerned.
    //
    // Note that isBuiltin() tells us whether the module is built into the
    // version of Node on which ESLint is running. Whether the module is
    // available in Electron's version of Node is a separate matter.
    //
    if (isBuiltin (s))
      return {kind: "builtin", name: s.replace (/^node:/, "")};

    // One reason for going through TypeScript here is that we want the
    // dependency policy to apply to the file that the import resolves
    // to. Consider, for example, the addition of a path mapping to
    // one of the TypeScript configurations. We shouldn't have to
    // teach this rule about the new way of referring to the file.
    //
    // Note that we use the configuration of the importing file. Two
    // zones need not agree on what a particular module specifier
    // refers to.
    //
    // Note that we rely on the webpack configuration to resolve an
    // import of a file in the repository to the same file as TypeScript.
    // Nothing checks this for now, so a change to either configuration
    // could invalidate the checks we make here.
    //
    // The application's imports are resolved in ES module mode (which
    // matters for conditional exports and imports in package.json). Note
    // that TypeScript allows this to be overridden for type-only imports,
    // which we don't permit (see check() below).
    //
    const m = ts.resolveModuleName (s,
                                    file,
                                    compiler_options (z.tsconfig),
                                    ts.sys,
                                    undefined,
                                    undefined,
                                    ts.ModuleKind.ESNext).resolvedModule;

    if (m === undefined)
      return {kind: "unresolved"};

    // Deal with packages before checking whether the file is in the
    // repository. In a normal installation the node_modules directory
    // is itself underneath the repository root. So without this check
    // we would end up treating practically every installed dependency
    // as a file in the repository that happens to be in no zone.
    //
    // Note that we check the path returned by the resolver before
    // resolving any remaining symbolic links in it. In particular,
    // a package linked into node_modules may be physically located
    // outside the repository.
    //
    // For a file in the repository, we only look at its path within the
    // repository: the directories above the root have nothing to do with
    // it, even if one of them is called node_modules (TypeScript's own
    // flag says external library for every such file).
    //
    const f = m.resolvedFileName;
    const in_repository = inside (top, f);
    const segments = in_repository?.split ("/");
    const vendored = segments !== undefined && segments[0] === "vendor"
      ? segments[1]
      : undefined;
    const packaged = segments === undefined
      ? (m.isExternalLibraryImport === true ||
         split_path (f, node_path).includes ("node_modules"))
      : segments.includes ("node_modules") || vendored !== undefined;

    if (packaged)
    {
      // Normally the resolver can tell us which package the file
      // belongs to. Failing that, try to recover the package name
      // from the path of the file.
      //
      const n = m.packageId?.name ?? vendored ?? package_path_name (f);

      // If we cannot establish which package this is, then we have
      // no basis on which to permit the import.
      //
      if (n === undefined)
        return {kind: "outside", path: f};

      return {kind: "package", name: package_name (n)};
    }

    // Resolve any symbolic links that may remain in the path. Otherwise
    // a file in one zone could be made to appear to belong to another
    // simply by creating a symbolic link to it.
    //
    // Note that this only applies to the files that get this far. A file
    // under node_modules was classified as a package above, by the path
    // the resolver gave us.
    //
    const r = inside (top, realpathSync (f));

    if (r === undefined)
      return {kind: "outside", path: f};

    return {kind: "file", path: r, zone: find_zone (p, r)};
  }

  return ESLintUtils.RuleCreator.withoutDocs<[], message> ({
    meta: {
      type: "problem",
      schema: [],
      messages: {
        computed:     "'{{from}}' may only import string literals",
        commonjs:     "'{{from}}' may not use CommonJS imports",
        denied:       "'{{from}}' may not import '{{to}}'",
        dynamic:      "'{{from}}' may not use import ()",
        linked:       "'{{file}}' is a symbolic link to '{{to}}'",
        resolution_mode:
          "'{{from}}' may not override the resolution mode of an import",
        type_only:    "'{{from}}' may only import types from '{{to}}' " +
                      "(with import type and export type)",
        unknown_zone: "'{{file}}' is in no zone of the dependency policy",
        unresolved:   "'{{from}}' imports '{{to}}', which doesn't resolve",
      },
      defaultOptions: [],
    },

    create (context)
    {
      // The policy concerns itself with the application proper (xi/
      // at the time of this writing). For example, the tests may need
      // to instantiate parts of the application that would normally
      // only be instantiated by the composition root.
      //
      // So bail out early for files outside this part of the repository
      // without registering any of the visitors.
      //
      // Note that we resolve symbolic links in the file's path, the same as
      // in the root's. Otherwise running ESLint through a symbolic link to
      // the repository would place every file outside of it, and turn the
      // rule off.
      //
      const file = canonical (context.physicalFilename);
      const path = inside (top, file);

      // A file in the application that is a symbolic link to another place
      // in the repository (itself, and through a directory) would belong to
      // two zones, and there is no reason for the application to have one.
      //
      const named = named_path (top, context.physicalFilename);

      if (named !== undefined &&
          named !== path      &&
          (named.startsWith (p.root) || path?.startsWith (p.root) === true))
      {
        return {
          Program (n): void
          {
            context.report ({node: n,
                             messageId: "linked",
                             data: {file: named, to: path ?? file}});
          },
        };
      }

      if (path === undefined || !path.startsWith (p.root))
        return {};

      const z = find_zone (p, path);

      // Every file underneath the application directory is expected
      // to belong to a zone. If someone adds a directory that doesn't
      // belong to any of the existing zones, then a decision has to
      // be made as to what dependencies its contents are permitted
      // to have.
      //
      // Note that we want to diagnose this even if the file doesn't
      // have any imports. So report it on the Program node and skip
      // the rest of the checks since we have no policy to apply.
      //
      if (z === undefined)
      {
        return {
          Program (n): void
          {
            context.report ({node: n,
                             messageId: "unknown_zone",
                             data: {file: path}});
          },
        };
      }

      const here: zone = z;
      const from = here.name;

      // Check an import from the current file. The form of the import
      // is supplied by the visitor (see below) since it is relevant to
      // the policy in addition to what is being imported.
      //
      // Note that type refers to an explicitly type-only import as
      // opposed to an import whose contents happen to only be used
      // as types.
      //
      function
      check (n: TSESTree.Node,
             source: TSESTree.Node,
             type: boolean,
             dynamic: boolean): void
      {
        // Deal with the restrictions on the form of the import first.
        // If a zone is not permitted to use dynamic imports, then
        // what such an import refers to is immaterial.
        //
        if (dynamic && !here.dynamic)
        {
          context.report ({node: n, messageId: "dynamic", data: {from}});
          return;
        }

        // We need to be able to establish what is being imported without
        // evaluating the expression. For now we require a string literal
        // in all cases, including import().
        //
        if (source.type !== AST_NODE_TYPES.Literal ||
            typeof source.value !== "string")
        {
          context.report ({node: source,
                           messageId: "computed",
                           data: {from}});
          return;
        }

        const s = source.value;
        const d = classify (here, file, s);

        switch (d.kind)
        {
          case "unresolved":
          {
            // We can only check a dependency against the policy if we
            // know what the import resolves to.
            //
            context.report ({node: source,
                             messageId: "unresolved",
                             data: {from, to: s}});
            return;
          }
          case "builtin":
          {
            if (!here.builtins)
              context.report ({node: source,
                               messageId: "denied",
                               data: {from, to: `node:${d.name}`}});
            return;
          }
          case "package":
          {
            // Some zones can use arbitrary packages, with the exception of
            // those reserved for use by particular parts of the
            // application. Note that a reserved package can still be
            // permitted explicitly in such a zone.
            //
            const ok = here.packages.includes (d.name) ||
                       (here.packages.includes ("*") &&
                        !p.reserved.includes (d.name));

            if (!ok)
              context.report ({node: source,
                               messageId: "denied",
                               data: {from, to: d.name}});
            return;
          }
          case "outside":
          {
            context.report ({node: source,
                             messageId: "denied",
                             data: {from, to: s}});
            return;
          }
          case "file":
          {
            const to = d.zone?.name;

            // Note that an ordinary dependency on a zone implies that
            // we can use its types as well. So there is no need to
            // repeat the zone in type_imports if it is already present
            // in imports.
            //
            // This applies to imports from the same zone too. If a
            // zone is to be internally unrestricted, then its own
            // name should appear in its imports.
            //
            if (to !== undefined && here.imports.includes (to))
              return;

            if (to !== undefined && here.type_imports.includes (to))
            {
              // Require the declaration itself to be type-only so that the
              // dependency cannot acquire a runtime component.
              //
              if (!type)
                context.report ({node: source,
                                 messageId: "type_only",
                                 data: {from, to}});
              return;
            }

            // Note that there can be files in the repository that the
            // application is not supposed to depend on (the tests, for
            // example). Such files belong to no zone.
            //
            context.report ({node: source,
                             messageId: "denied",
                             data: {from, to: to ?? d.path}});
            return;
          }
        }
      }

      function
      report_mode (n: TSESTree.Node): void
      {
        context.report ({node: n, messageId: "resolution_mode", data: {from}});
      }

      // Keep the interpretation of the various forms of import here,
      // close to the corresponding AST nodes. Once we have established
      // the nature of the import, the rest of the checking is the
      // same regardless of how the dependency came about.
      //
      return {
        ImportDeclaration (n): void
        {
          // Note that with verbatimModuleSyntax an import declaration
          // containing only inline type specifiers can still result in
          // importing the module for its side effects. This is why we
          // require the entire declaration to be type-only.
          //
          if (overrides_mode (n.attributes))
            report_mode (n);
          else
            check (n, n.source, n.importKind === "type", false);
        },

        ExportNamedDeclaration (n): void
        {
          // A re-export can refer to a declaration in the current module,
          // in which case there is no additional dependency to check.
          //
          if (n.source !== null)
          {
            if (overrides_mode (n.attributes))
              report_mode (n);
            else
              check (n, n.source, n.exportKind === "type", false);
          }
        },

        ExportAllDeclaration (n): void
        {
          if (overrides_mode (n.attributes))
            report_mode (n);
          else
            check (n, n.source, n.exportKind === "type", false);
        },

        ImportExpression (n): void
        {
          check (n, n.source, false, true);
        },

        TSImportType (n): void
        {
          // This is the import("...").T form of referring to a type in
          // another module. It has no runtime component.
          //
          if (overrides_type_mode (n.options))
            report_mode (n);
          else
            check (n, n.source, true, false);
        },

        TSImportEqualsDeclaration (n): void
        {
          // TypeScript's import-equals declaration can either refer
          // to an external module (the require() form) or introduce
          // an alias for an existing qualified name. It is only the
          // former that concerns us here.
          //
          if (n.moduleReference.type ===
              AST_NODE_TYPES.TSExternalModuleReference)
            context.report ({node: n,
                             messageId: "commonjs",
                             data: {from}});
        },

        CallExpression (n): void
        {
          // Note that we do this without establishing what require refers
          // to. For now we assume there is no legitimate reason to have a
          // function by this name in the application.
          //
          // We make no attempt to catch more elaborate ways of obtaining
          // a module loader. The purpose of this rule is to catch
          // inadvertent violations of the dependency policy.
          //
          if (n.callee.type === AST_NODE_TYPES.Identifier &&
              n.callee.name === "require")
            context.report ({node: n,
                             messageId: "commonjs",
                             data: {from}});
        },
      };
    },
  });
}

// Return the ESLint plugin for enforcing the dependency policy.
//
// The types used by typescript-eslint to describe a rule differ from
// those used by ESLint itself. Here we use the plugin type provided by
// typescript-eslint for this purpose (which is what it uses for its
// own plugins).
//
export function
make_plugin (root: string, p: policy): CompatiblePlugin
{
  const r = {
    meta:  {name: "xi"},
    rules: {boundaries: make_boundaries (root, p)},
  };

  return r;
}
