import js from "@eslint/js";
import stylistic from "@stylistic/eslint-plugin";

import {
  defineConfig,
} from "eslint/config";

import hooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

import {
  make_plugin,
} from "./eslint/boundaries.mts";

import {
  xi,
} from "./eslint/policy.mts";

const root = import.meta.dirname;

// The division of the source tree for the purposes of type checking. The
// idea here is that when linting a file we should see the same declarations
// and have the same compiler options in effect as when checking that file
// with tsc.
//
// Note that this division is somewhat coarser than the one we use for
// checking dependencies (see eslint/policy.mts). For example, the whole of
// xi/main is checked with the same TypeScript configuration even though
// there are parts of it that are supposed to have very little in common
// with the environment in which they run.
//
// If we move things around in the source tree, then we will normally need
// to make corresponding changes here and in the TypeScript configurations.
//
// @@ Perhaps at some point we should derive these sets of files from the
//    TypeScript configurations. For now the correspondence between the
//    two is sufficiently obvious.
//
const shared   = ["xi/shared/**/*.ts"];
const main     = ["xi/xi.ts",
                  "xi/preload.ts",
                  "xi/steam-user.d.ts",
                  "xi/steam-user-lzma.ts",
                  "xi/main/**/*.ts"];
const renderer = ["xi/renderer/**/*.ts",
                  "xi/renderer/**/*.tsx",
                  "tests/unit/renderer/**/*.tsx"];
const tools    = ["*.ts", "*.mts", "eslint/**/*.mts", "tests/**/*.ts"];

const source = [...shared, ...main, ...renderer];

export default defineConfig (
  {
    // Ignore everything that is installed or produced as part of the
    // development process. In particular, some of these directories may
    // contain JavaScript generated from the very files we are about to
    // lint.
    //
    // Note that this has to be a configuration object of its own for the
    // ignores to apply globally.
    //
    ignores: [
      "node_modules/",
      ".webpack/",
      "out/",
      "test-results/",
      "playwright-report/",
    ],
  },
  {
    // We expect there to be a reason for making an exception to a rule in
    // the source code. It is quite easy for this reason to cease to apply
    // after changing the code and for the exception to then go unnoticed.
    // In particular, a leftover disable directive could end up suppressing
    // a diagnostic for a completely unrelated change in the same vicinity.
    //
    linterOptions: {
      reportUnusedDisableDirectives: "error",
      reportUnusedInlineConfigs:     "error",
    },
  },

  // Start with the recommended JavaScript rules and the strict set of
  // TypeScript rules that have access to type information. The latter
  // requires us to arrange for each file to be associated with a
  // TypeScript project (see below).
  //
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,

  // Note that we check a file in xi/shared with its own configuration even
  // though it will presumably be part of one or both of the other
  // application projects as well. It is this configuration that describes
  // what the shared code can assume about its environment.
  //
  // We specify the directory relative to which the project paths are
  // interpreted explicitly so that their resolution does not depend on
  // where ESLint was invoked from (for example, from an editor).
  //
  {
    files: shared,
    languageOptions: {parserOptions: {project: "tsconfig.shared.json",
                                      tsconfigRootDir: root}},
  },
  {
    files: main,
    languageOptions: {parserOptions: {project: "tsconfig.main.json",
                                      tsconfigRootDir: root}},
  },
  {
    files: renderer,
    languageOptions: {parserOptions: {project: "tsconfig.renderer.json",
                                      tsconfigRootDir: root}},
  },
  {
    files: tools,
    languageOptions: {
      parserOptions: {project: "tsconfig.tools.json",
                      tsconfigRootDir: root},

      // This code runs in the Node environment of the development
      // machine. Keep the corresponding ESLint globals local to this
      // configuration so that we don't end up declaring them for every
      // part of the application.
      //
      globals: globals.node,
    },
  },

  // Some conventions for writing TypeScript code that go beyond what we
  // get from the strict configuration above.
  //
  {
    files: [...source, ...tools],
    rules: {
      // We want to be able to tell from an import declaration whether it
      // introduces a dependency that will be present at runtime. In some
      // parts of the application this distinction is part of the design
      // (see the type-only dependencies in the boundary policy).
      //
      // In particular, keep the imports of types in a separate declaration
      // so that we can see the extent of the runtime dependency without
      // having to examine each name in a potentially long list of imports.
      //
      "@typescript-eslint/consistent-type-imports": [
        "error",
        {prefer: "type-imports", fixStyle: "separate-type-imports"},
      ],

      // The return type of a function is normally part of what we want to
      // specify when writing it. Without an explicit return type, a change
      // to the implementation may end up changing what the function
      // promises to its callers without there being anything in the
      // declaration to suggest that this has happened.
      //
      "@typescript-eslint/explicit-function-return-type": "error",
    },
  },

  // The layout conventions for Xi's TypeScript code. In cases where
  // there is more than one sensible way to lay out a construct, we
  // generally leave the decision to whoever is writing the code.
  //
  {
    files: [...source, ...tools],
    plugins: {"@stylistic": stylistic},
    rules: {
      "@stylistic/brace-style": [
        "error",
        "allman",
        {allowSingleLine: true},
      ],

      "@stylistic/nonblock-statement-body-position": ["error", "below"],
      "@stylistic/function-call-spacing":            ["error", "always"],
      "@stylistic/space-before-function-paren":      ["error", "always"],

      // If we have to continue a list on another line, then normally we
      // want the rest of the list to start in the same column as its first
      // element. This comes up quite often with calls where we have an
      // object literal as one of the arguments (this file being a good
      // example).
      //
      // Note that the indentation in this case is a function of where we
      // started the list on the first line and may have little to do with
      // the indentation of the enclosing statement.
      //
      "@stylistic/indent": [
        "error",
        2,
        {
          FunctionDeclaration: {parameters: "first"},
          FunctionExpression:  {parameters: "first"},
          CallExpression:      {arguments: "first"},
          ObjectExpression:    "first",
          ArrayExpression:     "first",
        },
      ],

      "@stylistic/max-len": ["error", {code: 80}],
      "@stylistic/quotes":  ["error", "double", {avoidEscape: true}],
      "@stylistic/semi":    ["error", "always"],

      // Allow extending a multiline list by adding a line without having
      // to modify the preceding one. For calls and function declarations
      // we keep the C++ convention of having no comma after the last
      // argument/parameter.
      //
      "@stylistic/comma-dangle": [
        "error",
        {
          arrays:    "always-multiline",
          objects:   "always-multiline",
          imports:   "always-multiline",
          exports:   "always-multiline",
          functions: "never",
        },
      ],

      "@stylistic/object-curly-spacing": ["error", "never"],

      // We sometimes want to line up the values in an object literal
      // (see, for example, the options to the indentation rule above).
      // Leave the amount of additional space to whoever is laying out
      // the code.
      //
      "@stylistic/key-spacing": ["error", {mode: "minimum"}],

      "@stylistic/arrow-parens":            ["error", "always"],
      "@stylistic/keyword-spacing":         "error",
      "@stylistic/comma-spacing":           "error",
      "@stylistic/no-trailing-spaces":      "error",
      "@stylistic/eol-last":                ["error", "always"],
      "@stylistic/no-multiple-empty-lines": ["error", {max: 2}],

      // We want each name in a named import to be on a separate line.
      // The set of names we import from a module tends to change quite
      // independently of the rest of the declaration and laying it out
      // this way makes such changes easier to follow in a diff.
      //
      // Unfortunately, the rule that we use to enforce this convention
      // is concerned with pretty much every kind of list in the language.
      // For most of these we want to decide how to lay things out based
      // on what makes sense in the context of the surrounding code.
      //
      // So for now we turn off the rule for everything except named
      // imports.
      //
      // @@ If we upgrade the stylistic plugin, check whether there are
      //    any new kinds of lists that we need to disable here. It would
      //    be nice to have a way of opting into this rule for a particular
      //    kind of list.
      //
      "@stylistic/list-style": [
        "error",
        {
          overrides: {
            "ImportDeclaration":          {singleLine: {maxItems: 0}},
            "()":                           "off",
            "[]":                           "off",
            "{}":                           "off",
            "<>":                           "off",
            "ArrayExpression":              "off",
            "ArrayPattern":                 "off",
            "ArrowFunctionExpression":      "off",
            "CallExpression":               "off",
            "ExportNamedDeclaration":       "off",
            "FunctionDeclaration":          "off",
            "FunctionExpression":           "off",
            "IfStatement":                  "off",
            "ImportAttributes":             "off",
            "JSONArrayExpression":          "off",
            "JSONObjectExpression":         "off",
            "NewExpression":                "off",
            "ObjectExpression":             "off",
            "ObjectPattern":                "off",
            "TSDeclareFunction":            "off",
            "TSEnumBody":                   "off",
            "TSFunctionType":               "off",
            "TSInterfaceBody":              "off",
            "TSTupleType":                  "off",
            "TSTypeLiteral":                "off",
            "TSTypeParameterDeclaration":   "off",
            "TSTypeParameterInstantiation": "off",
          },
        },
      ],
    },
  },

  // Naming.
  //
  // The convention for the application is to use snake_case for the names
  // we come up with ourselves. The complication here is that quite a few
  // of the names that appear in TypeScript code may have been prescribed
  // by an interface that we are using.
  //
  // For such names we generally want to preserve the spelling used by
  // that interface. For example, when constructing an object to pass
  // to Electron we would like to be able to look up a property in the
  // Electron documentation under the name that appears in our code.
  //
  {
    files: [...source, ...tools],
    rules: {
      "@typescript-eslint/naming-convention": [
        "error",
        {
          selector:           "default",
          format:             ["snake_case"],
          leadingUnderscore:  "allow",
          trailingUnderscore: "allow",
        },

        // Default and namespace imports. In particular, we may want to
        // retain the name by which a default export is normally known
        // to users of the library.
        //
        // Note that the import selector does not cover named imports.
        //
        {
          selector: "import",
          format:   null,
        },

        // The rule cannot tell whether a property in an object literal
        // is something we came up with ourselves or something that is
        // part of an existing interface. Since we construct quite a few
        // objects of the latter kind, leave these names unchecked.
        //
        // Note that this exception applies to the literals. We still
        // check the names in the declarations of our own interfaces.
        //
        {
          selector: ["objectLiteralProperty", "objectLiteralMethod"],
          format:   null,
        },

        // A similar situation arises when taking an object apart. We
        // should be able to use a property under its original name
        // without having to introduce an alias just to satisfy the
        // naming convention.
        //
        {
          selector:  "variable",
          modifiers: ["destructured"],
          format:    null,
        },

        // These are the names under which Electron Forge's webpack plugin
        // makes the renderer and preload entry points available to the
        // main process. Keep the exception local to these names since we
        // have no say in how they are spelled.
        //
        {
          selector: "variable",
          filter:   {regex: "^MAIN_WINDOW(_PRELOAD)?_WEBPACK_ENTRY$",
                     match: true},
          format:   null,
        },

        // These are the names under which the language looks up the
        // conversion of an object to a string and to JSON (String() and
        // JSON.stringify() call them), so we have no say in how they are
        // spelled either.
        //
        {
          selector: "classMethod",
          filter:   {regex: "^(toString|toJSON)$", match: true},
          format:   null,
        },
      ],
    },
  },

  // There are some additional naming conventions that we have to follow
  // in the renderer for React. In particular, the case of the first
  // character of a name in JSX determines how that name is interpreted.
  // The name of a hook is similarly significant to the hooks lint rules.
  //
  // Note that specifying the options for a rule again in a subsequent
  // ESLint configuration object replaces the previous options. This is
  // why we have to repeat most of the above here.
  //
  // @@ Perhaps we should factor out the common selectors once we have a
  //    better idea of what exceptions we are going to need on either
  //    side of the application.
  //
  {
    files: renderer,
    rules: {
      "@typescript-eslint/naming-convention": [
        "error",
        {
          selector:           "default",
          format:             ["snake_case"],
          leadingUnderscore:  "allow",
          trailingUnderscore: "allow",
        },
        {
          selector: "import",
          format:   null,
        },
        {
          selector: ["objectLiteralProperty", "objectLiteralMethod"],
          format:   null,
        },
        {
          selector:  "variable",
          modifiers: ["destructured"],
          format:    null,
        },

        // A component that we intend to use by name in JSX needs to start
        // with an upper-case letter. There doesn't appear to be a way to
        // express "a function that we intend to use as a component" in
        // terms of the naming-convention selectors.
        //
        // So we approximate this by allowing functions and variables
        // whose names start with an upper-case letter to use PascalCase.
        // It is up to us to reserve such names for components.
        //
        {
          selector: ["function", "variable"],
          filter:   {regex: "^[A-Z]", match: true},
          format:   ["PascalCase"],
        },

        // The DOM's Window interface, which the renderer extends with
        // what the preload exposes (window.xi). Declaration merging needs
        // the DOM's own spelling.
        //
        {
          selector: "interface",
          filter:   {regex: "^Window$", match: true},
          format:   null,
        },

        // Similarly, allow the conventional spelling of React hooks.
        // The significance here is in the use prefix followed by an
        // upper-case letter, which is how the hooks rule recognizes
        // calls to custom hooks.
        //
        {
          selector: ["function", "variable"],
          filter:   {regex: "^use[A-Z]", match: true},
          format:   ["camelCase"],
        },
      ],
    },
  },

  // The rules that pertain to the use of React hooks. Keep these in the
  // renderer configuration since this is the only part of the application
  // where we expect React code to reside.
  //
  {
    files: renderer,
    plugins: {"react-hooks": {rules: hooks.rules}},
    rules: {
      "react-hooks/rules-of-hooks":  "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },

  // Check that the dependencies introduced by the source code conform to
  // the dependency rules described in the design (see eslint/policy.mts
  // for the representation of these rules).
  //
  // Note that we deliberately don't use source for the set of files to
  // which this rule applies. If someone adds a directory under xi/ that
  // we haven't made provisions for, then we want the boundary rule to
  // complain that it doesn't know what part of the application a file
  // in this directory belongs to.
  //
  // Had we used source here, adding such a directory without making the
  // corresponding changes to this configuration could result in its
  // contents never being subject to the boundary checks in the first
  // place.
  //
  {
    files: ["xi/**/*.ts", "xi/**/*.tsx"],
    plugins: {xi: make_plugin (root, xi)},
    rules: {
      "xi/boundaries": "error",

      // An import declaration is not the only means by which TypeScript
      // code can acquire a dependency. In particular, a file can bring
      // additional declarations into the TypeScript program by means of
      // a triple-slash reference directive.
      //
      // This would be somewhat problematic for us since one of the
      // assumptions we make when checking a part of the source tree is
      // that the ambient declarations available to its code are those
      // specified in the corresponding TypeScript configuration.
      //
      // We have no use for these directives in the application at the
      // moment. Disallow them here since they aren't something the
      // boundary rule deals with.
      //
      "@typescript-eslint/triple-slash-reference": [
        "error",
        {path: "never", types: "never", lib: "never"},
      ],
    },
  },

  // The core of the application is supposed to perform its work
  // synchronously and without making use of the environment in which
  // it happens to run.
  //
  // The dependency restrictions get us part of the way there. There are,
  // though, things we can do in TypeScript that would violate this
  // arrangement without introducing an import of any kind. For example,
  // a function in the core could decide to obtain the current time by
  // calling Date.now(). We would then have a function whose result can
  // change from one invocation to the next with nothing having changed
  // as far as its caller is concerned.
  //
  // The arrangement we want is for the caller to obtain such a value
  // and pass it to the core. This way we can reproduce the circumstances
  // under which the core made a particular decision.
  //
  // There is only so much of this property of the code that we can check
  // with a linter. The rules below should catch most of the obvious cases
  // of someone inadvertently introducing such a dependency. We still
  // need to establish that the code conforms to the design when reviewing
  // it.
  //
  {
    files: ["xi/main/core/**/*.ts"],
    rules: {
      // Some of these names are available as part of the ECMAScript
      // library and would be available to the core regardless of what
      // environment we type-check it in.
      //
      // In the case of Date we disallow the whole facility even though
      // some of its uses (constructing a date from a timestamp supplied
      // by the caller, for example) would be perfectly legitimate as
      // far as determinism is concerned. For now we have no need to
      // distinguish between these uses.
      //
      // Note that we prohibit globalThis as well. Otherwise, for some of
      // these names it would be sufficient to qualify the name with
      // globalThis to avoid the check.
      //
      "no-restricted-globals": [
        "error",
        "Date",
        "Promise",
        "crypto",
        "fetch",
        "globalThis",
        "performance",
        "process",
        "queueMicrotask",
        "setImmediate",
        "setInterval",
        "setTimeout",
      ],

      "no-restricted-syntax": [
        "error",

        // There are provisions in the language itself for asynchronous
        // execution that don't require an explicit reference to Promise.
        // In particular, we could make a function asynchronous without
        // referring to Promise anywhere in its declaration or body.
        //
        {selector: ":function[async=true]",
         message:  "the core is synchronous"},

        {selector: "AwaitExpression",
         message:  "the core is synchronous"},

        {selector: "ForOfStatement[await=true]",
         message:  "the core is synchronous"},

        // We do want to be able to use Math in the core. The part of it
        // that is of concern to us here is random(), the state of which
        // is maintained outside of the application and is inaccessible
        // to us.
        //
        // @@ This only catches a particular way of referring to random
        //    (Math.random and Math[random]). For example, we could get
        //    hold of it by destructuring Math. If this becomes an issue,
        //    we may need a rule that deals with references to Math in
        //    a somewhat more systematic fashion.
        //
        {selector: "MemberExpression[object.name='Math']" +
                   "[property.name='random']",
         message:  "the core is deterministic"},
      ],
    },
  },
  {
    // The declarations of steam-user and lzma, which spell their names
    // their own way, and which nothing else of ours names: the composition
    // root maps them onto the Steam adapter's.
    //
    files: ["xi/steam-user.d.ts"],
    rules: {
      "@typescript-eslint/naming-convention": "off",
    },
  }
);
