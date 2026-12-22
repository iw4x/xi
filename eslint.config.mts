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

// The sets of files for which we use the respective TypeScript
// configurations when obtaining type information in ESLint.
//
// What we would like to achieve here is that a rule which looks at the
// type of an expression sees more or less what tsc would see when
// compiling the file. In particular, we don't want such a rule to
// succeed by virtue of a declaration being available to it which the
// compiler wouldn't have seen.
//
// Note that for this purpose we are interested in the environment in
// which a file is compiled. For example, there are several parts of
// xi/main which are subject to quite different restrictions as far as
// their dependencies are concerned (see eslint/policy.mts). From the
// TypeScript compiler's point of view, though, they all belong to the
// same project.
//
// We include the renderer tests in the renderer project since some of
// these tests exercise the React components and need to be compiled in
// much the same environment as the components themselves.
//
// Note that if we add a file somewhere outside of these sets, then we
// will need to make provisions for obtaining type information for it
// here in addition to making it part of one of the TypeScript projects.
//
// @@ Perhaps we should arrange to obtain these sets of files from the
//    TypeScript configurations themselves. For now there are sufficiently
//    few of them and the correspondence is fairly easy to establish.
//
const shared   = ["xi/shared/**/*.ts"];
const main     = ["xi/xi.ts",
                  "xi/preload.ts",
                  "xi/main/**/*.ts",
                  "xi/testing/**/*.ts"];
const renderer = ["xi/renderer/**/*.ts",
                  "xi/renderer/**/*.tsx",
                  "tests/unit/renderer/**/*.tsx"];
const tools    = ["*.ts", "*.mts", "eslint/**/*.mts", "tools/**/*.mts",
                  "tests/**/*.ts"];

const vendor   = ["vendor/*/src/**/*.ts"];

const source = [...shared, ...main, ...renderer, ...vendor];

export default defineConfig (
  {
    // Ignore the directories that can be populated as a result of running
    // the development tools. For example, after packaging the application
    // we may have another representation of much of the source tree under
    // out/ which we certainly have no interest in linting.
    //
    // We make this a separate configuration object since we want ESLint
    // to exclude these directories before it starts looking for applicable
    // configurations for the files in them. If we were to add ignores to
    // one of the configurations below, then we would only be excluding
    // the corresponding files from that particular configuration.
    //
    ignores: [
      "node_modules/",
      "vendor/*/*",
      "!vendor/*/src/",
      ".webpack/",
      "out/",
      "test-results/",
      "playwright-report/",
    ],
  },
  {
    // There will presumably be cases where we have a good reason to
    // suppress a diagnostic in a particular piece of code. The question
    // then is what happens to the suppression when we come back some time
    // later and change that code.
    //
    // It is quite easy to make a change which obviates the need for the
    // suppression without noticing that we have done so. And if we leave
    // it in place, then another change in the same vicinity could
    // introduce a problem which we would otherwise have diagnosed.
    //
    // So ask ESLint to complain about suppressions which no longer have
    // any effect. The same goes for changes to the configuration made
    // from within the source code.
    //
    linterOptions: {
      reportUnusedDisableDirectives: "error",
      reportUnusedInlineConfigs:     "error",
    },
  },

  // Start with the recommended JavaScript configuration and the strict
  // TypeScript configuration.
  //
  // We are interested in quite a few of the checks that require access
  // to the TypeScript type information. For example, whether it makes
  // sense to check the result of a call for undefined may only be
  // apparent after looking at the declaration of the called function
  // (which could be in another file).
  //
  // The strictTypeChecked configuration enables such checks but leaves
  // it up to us to arrange for the parser to obtain the necessary type
  // information (see below).
  //
  // Note that the TypeScript configuration takes care of disabling a
  // number of the JavaScript rules for which it provides TypeScript-aware
  // equivalents. Keep the order of the two configurations here.
  //
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,

  // Associate each file with the project which describes the environment
  // in which we expect it to be compiled.
  //
  // In the case of xi/shared, a file may conceivably be part of several
  // TypeScript programs. For example, importing something from shared
  // into the renderer will cause the compiler to process the shared
  // declaration in the context of the renderer project.
  //
  // For the purposes of linting that declaration, though, we want to
  // use the shared project. It is this project that describes what the
  // implementation in xi/shared can assume about its environment. In
  // particular, we don't want to end up linting a shared file with the
  // DOM declarations available to it simply by virtue of the file being
  // used by the renderer.
  //
  // Note that we specify tsconfigRootDir explicitly. It is quite common
  // for an editor to invoke ESLint with a working directory other than
  // the root of the repository and we would like to get the same result
  // in this case as when running ESLint from the command line.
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
    files: vendor,
    languageOptions: {
      parserOptions: {project: "tsconfig.vendor.json",
                      tsconfigRootDir: root},
      globals: globals.node,
    },
    rules: {
      "no-restricted-imports": [
        "error",
        {patterns: [{regex: "(^|/)xi(/|$)",
                     message: "the Steam libraries may not import Xi"}]},
      ],
    },
  },
  {
    files: tools,
    languageOptions: {
      parserOptions: {project: "tsconfig.tools.json",
                      tsconfigRootDir: root},

      // The tools are executed in the Node environment in which we are
      // developing the application. For example, it is perfectly
      // reasonable for a script here to examine process.env in order
      // to decide how to go about packaging the application.
      //
      // Note that these are ESLint's notions of the global names and
      // are independent of the declarations made available by the
      // TypeScript configuration.
      //
      // Keep them local to this configuration since we don't want the
      // mere fact that we use Node to build the application to have
      // any effect on what ESLint considers a global name elsewhere.
      //
      globals: globals.node,
    },
  },

  // A few conventions concerning the declarations in the application.
  // We would like the declaration of an entity to tell us as much as
  // reasonably possible about how the entity can be used without having
  // to go and look at its implementation.
  //
  {
    files: [...source, ...tools],
    rules: {
      // In quite a few places in the application the distinction between
      // a dependency on a type and a dependency on its implementation is
      // significant (see eslint/policy.mts).
      //
      // For example, one part of the application may need to know the
      // shape of the result produced by another part without having any
      // business invoking the function that produces that result.
      //
      // So spell out which of the imports are type imports. We could
      // place type and non-type imports in the same import declaration
      // but then we would have to examine the individual names in the
      // declaration to establish what dependency it introduces at
      // runtime.
      //
      // With separate declarations we can get a fairly good idea of this
      // by looking at the imports at the beginning of the file.
      //
      "@typescript-eslint/consistent-type-imports": [
        "error",
        {prefer: "type-imports", fixStyle: "separate-type-imports"},
      ],

      // Normally when writing a function we already have some idea of
      // what we expect it to return to its caller. Spell this out in the
      // declaration and let the compiler check that the implementation
      // agrees with it.
      //
      // Consider, for example, a function that is supposed to return a
      // value of some type T. If we later introduce another return path
      // and return undefined there, then with an inferred return type
      // we have effectively changed the interface of the function by
      // changing its implementation.
      //
      // The compiler may well diagnose the consequences of this change
      // somewhere among the callers. We would like it to diagnose the
      // problem at the point where we made the change (assuming, of
      // course, that changing the interface wasn't what we intended).
      //
      "@typescript-eslint/explicit-function-return-type": "error",
    },
  },

  // The conventions for laying out TypeScript code.
  //
  // For the most part we follow the conventions used for C++ code. In
  // particular, we try to lay out a construct in such a way that its
  // extent is apparent from the indentation of the surrounding code.
  //
  // Note that in a number of cases below we leave some latitude in how
  // a construct can be laid out. There are cases where the most readable
  // way of writing something depends on what comes before and after it
  // and there is little point in trying to make the linter decide this
  // for us.
  //
  {
    files: [...source, ...tools],
    plugins: {"@stylistic": stylistic},
    rules: {
      // Normally put the opening brace on a line of its own. There are,
      // though, a fair number of small functions in the application
      // where the whole implementation amounts to a single expression
      // and it is quite reasonable to lay out the body on one line.
      //
      // This is particularly useful if we have several such functions
      // next to each other and would like to be able to see what each
      // of them does at a glance.
      //
      "@stylistic/brace-style": [
        "error",
        "allman",
        {allowSingleLine: true},
      ],

      // For an if statement without a compound statement as its body,
      // put the controlled statement on the next line. This way the
      // extent of the if statement is apparent from the indentation
      // even when there are no braces to indicate it.
      //
      // Use the same convention for the bodies of the other control
      // statements.
      //
      "@stylistic/nonblock-statement-body-position": ["error", "below"],

      // Leave a space between a function name and the opening parenthesis,
      // both in a call and in the declaration of the function.
      //
      // This is the convention we use in C++ and there seems to be little
      // reason to develop a different one for TypeScript.
      //
      "@stylistic/function-call-spacing":       ["error", "always"],
      "@stylistic/space-before-function-paren": ["error", "always"],

      // There are two somewhat different situations in which we need
      // to indent a line. One is where the line belongs to a construct
      // nested in another construct (for example, a statement in a
      // compound statement). The other is where we couldn't fit the
      // whole of something on the preceding line.
      //
      // For the latter case, consider a call where we have several
      // arguments, some of which may themselves be calls. If we need to
      // continue the argument list on another line, then it is useful
      // to have the arguments start in the same column. We can then
      // tell which call an argument belongs to by looking at where its
      // first line starts.
      //
      // The same applies to an object literal used as an argument to
      // such a call. In this case we will have the indentation of the
      // object's properties relative to the beginning of the first
      // property, which in turn is relative to where the argument
      // starts (see, for example, the parserOptions above).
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

      // Keep the code reasonably readable when looking at it in a
      // terminal or in a side-by-side diff. In particular, having to
      // scroll horizontally to read the rest of a comment somewhat
      // defeats the purpose of having the comment next to the code
      // it describes.
      //
      "@stylistic/max-len": ["error", {code: 80}],

      // Use double quotes for string literals. In cases where the string
      // itself contains a double quote it may be more readable to use
      // single quotes, so allow this if it saves us having to escape
      // something in the string.
      //
      "@stylistic/quotes": ["error", "double", {avoidEscape: true}],

      // Spell out the end of a statement. There are cases in JavaScript
      // where the meaning of a statement without a semicolon depends on
      // what happens to be on the next line. We don't have much use for
      // this aspect of the language.
      //
      "@stylistic/semi": ["error", "always"],

      // If we lay out an object literal with one property per line, then
      // it is quite common to subsequently add another property at the
      // end. With a comma after the last property we can do this without
      // having to touch a line that has otherwise remained unchanged.
      //
      // The same reasoning applies to a number of other constructs
      // where we tend to add and remove individual elements over the
      // course of developing the application.
      //
      // For function declarations and calls we follow the C++ convention
      // and omit the comma after the last parameter/argument.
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

      // Note that for small object literals we often place the whole
      // literal on one line (for example, when supplying the options
      // for a rule in this configuration).
      //
      "@stylistic/object-curly-spacing": ["error", "never"],

      // There are cases where an object literal is effectively a small
      // table (see, for example, the options to the indentation rule
      // above). It is useful in this case to line up the values so that
      // we can see at a glance how they differ from each other.
      //
      // It is up to whoever lays out the literal to decide whether it
      // makes sense to do this. As far as the linter is concerned, we
      // just want there to be at least one space after the colon.
      //
      "@stylistic/key-spacing": ["error", {mode: "minimum"}],

      // Parenthesize the parameter list of an arrow function even in the
      // simple case where it consists of a single name. We may well want
      // to specify the type of this parameter later, in which case we
      // would have to parenthesize the list anyway.
      //
      "@stylistic/arrow-parens":            ["error", "always"],
      "@stylistic/keyword-spacing":         "error",
      "@stylistic/comma-spacing":           "error",
      "@stylistic/no-trailing-spaces":      "error",
      "@stylistic/eol-last":                ["error", "always"],
      "@stylistic/no-multiple-empty-lines": ["error", {max: 2}],

      // We normally want to lay out a named import with one name per
      // line. The interesting changes to such an import declaration
      // tend to be changes to the set of names we import from the module
      // and this way each such change will be represented by a line in
      // the diff.
      //
      // There is a bit of an issue with expressing this in terms of the
      // list-style rule. The rule deals with most of the constructs in
      // the language which contain something resembling a list and, if
      // left to its own devices, it will attempt to enforce a particular
      // layout for all of them.
      //
      // Consider, for example, an array literal with three elements. In
      // one place we may be enumerating the values of a small enumeration
      // and it makes sense to see the whole thing on one line. In another
      // place the elements may be sufficiently involved to warrant a
      // separate line for each of them. We want to be able to make this
      // decision based on the code in which the literal appears.
      //
      // So disable the rule for the other kinds of lists that it knows
      // about.
      //
      // @@ Check this when upgrading the stylistic plugin. Presumably
      //    if support for another kind of list is added to the rule,
      //    then we may have to add it to the set below. It would be
      //    nice to be able to opt into the rule for just one kind of
      //    list.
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
  // Use snake_case for the names introduced by the application. There
  // are quite a few names in the implementation for which the spelling
  // has already been decided for us, though.
  //
  // For example, when constructing an object to pass to Electron, we
  // would like the names appearing in the literal to correspond to the
  // names under which the properties are described in the Electron
  // documentation. It would be somewhat tedious to have to suppress a
  // diagnostic each time we construct such an object.
  //
  // So the approach here is to enforce the convention where we can
  // reasonably expect to have had a say in the choice of the name and
  // make exceptions for the cases where this assumption doesn't hold.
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

        // In the case of a default import we will often use the name
        // under which the entity is referred to in the library's
        // documentation. For example, if the documentation uses a
        // particular name when showing how to call a function exported
        // by the library, then it is useful to see the same name at
        // the point where we call it.
        //
        // We allow the same for namespace imports.
        //
        // Note that the import selector doesn't cover the names in a
        // named import declaration.
        //
        {
          selector: "import",
          format:   null,
        },

        // There are two fairly common uses of an object literal in
        // the application. We may be constructing an object whose
        // interface we declared somewhere else in Xi. We may equally
        // well be constructing an object to be passed to some library
        // whose interface we have no control over.
        //
        // Unfortunately, the naming rule doesn't distinguish between
        // these two cases. We could suppress the rule locally whenever
        // we construct an object of the latter kind but that would
        // probably amount to a fair bit of clutter for little benefit.
        //
        // For the former case we will normally have a declaration of
        // the corresponding type and it is there that we should check
        // the spelling of the property names.
        //
        // So leave the names appearing in object literals unchecked.
        // Note that this exception doesn't extend to the declaration
        // of an interface.
        //
        {
          selector: ["objectLiteralProperty", "objectLiteralMethod"],
          format:   null,
        },

        // Much the same issue arises at the other end, when taking
        // apart an object obtained from a library. In this case the
        // name of the variable will presumably be that of the property
        // whose value we are extracting.
        //
        // We could introduce an alias for the property but that seems
        // a bit excessive if the sole purpose of the alias is to make
        // the spelling conform to the naming convention.
        //
        // Note that this exception is somewhat broader than we need
        // since we make no distinction between the object from a
        // library and an object constructed in the application.
        //
        {
          selector:  "variable",
          modifiers: ["destructured"],
          format:    null,
        },

        // Electron Forge's webpack plugin provides the main process
        // with the locations of the entry points that it is supposed
        // to use when creating the window.
        //
        // The names under which these locations are made available are
        // derived by the plugin from the name of the entry point in
        // the Forge configuration.
        //
        // We have corresponding declarations for these names in the
        // TypeScript code. Allow the plugin's spelling in this case.
        // Note that we only need the exception for main_window and
        // its preload at the moment.
        //
        // The same goes for XI_TEST, the constant that we define for
        // webpack ourselves (see forge.config.mts), spelled the way
        // such constants usually are.
        //
        {
          selector: "variable",
          filter:   {regex:
            "^(MAIN_WINDOW(_PRELOAD)?_WEBPACK_ENTRY|XI_TEST)$",
                     match: true},
          format:   null,
        },

        // There are a few names which have a special meaning to the
        // language implementation. For example, JSON.stringify() will
        // look for a method called toJSON() on an object in order to
        // obtain the value to be serialized.
        //
        // In the case of secret values it is particularly significant
        // that we spell these names correctly since it is partly by
        // means of these methods that we arrange for the value to be
        // redacted when converted to text.
        //
        // Allow the spelling expected by the language for the methods
        // of this kind that we currently implement.
        //
        {
          selector: "classMethod",
          filter:   {regex: "^(toString|toJSON)$", match: true},
          format:   null,
        },
      ],
    },
  },

  // There is a bit more to the naming convention in the renderer on
  // account of React.
  //
  // In particular, JSX assigns meaning to the case of the first letter
  // of the name of an element. Similarly, the rules concerning the use
  // of React hooks rely on a certain convention for the names of
  // functions in order to recognize which functions are hooks.
  //
  // We follow these conventions for the corresponding entities and
  // continue to use snake_case for the rest of the renderer code.
  //
  // Note that there is a somewhat unfortunate aspect of the way ESLint
  // combines the configurations here. If we specify options for a rule
  // in a later configuration, then these are the options that the rule
  // will see. In particular, we can't extend the set of selectors we
  // specified above by supplying just the few extra selectors that are
  // of interest to us here.
  //
  // So repeat the common part of the naming convention. We omit the
  // exceptions above for which we currently have no use in the renderer.
  //
  // @@ Perhaps factor out the common selectors at some point. For now
  //    it is quite useful to be able to see the whole set of rules
  //    applicable to either part of the application in one place.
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

        // A component which we want to refer to by name in JSX needs
        // to have a name starting with an upper-case letter. Otherwise
        // JSX will interpret the name as that of an intrinsic element
        // (for example, a div) and won't refer to the function we have
        // declared under that name.
        //
        // The somewhat tricky part here is deciding whether a function
        // is a component for the purposes of the naming convention.
        // There is nothing particularly special about the declaration
        // of many of these functions and we could have another function
        // with much the same type that we have no intention of using
        // as a component.
        //
        // So let the spelling of the name indicate which convention
        // we intend to follow. If the name starts with an upper-case
        // letter, then require the rest of the name to conform to the
        // PascalCase convention.
        //
        // It is up to us to use such names for components. The rule
        // cannot establish that a function to which we have given
        // such a name is actually used as a component.
        //
        {
          selector: ["function", "variable"],
          filter:   {regex: "^[A-Z]", match: true},
          format:   ["PascalCase"],
        },

        // The renderer's declaration of what is made available to it
        // by the preload is an extension of the Window interface
        // provided by the DOM declarations.
        //
        // In particular, we rely on TypeScript merging our declaration
        // of this interface with the existing declaration so that the
        // type of window includes the declaration of xi.
        //
        // For this to work we need to declare the interface under the
        // same name as in the DOM declarations.
        //
        {
          selector: "interface",
          filter:   {regex: "^Window$", match: true},
          format:   null,
        },

        // The convention for the name of a hook is significant to the
        // analysis performed by the React hooks plugin. In particular,
        // it uses the spelling of the called function's name in order
        // to recognize calls to custom hooks.
        //
        // If we were to call a hook use_something(), for example, then
        // the plugin wouldn't recognize this as a call to a hook on
        // account of its name and could miss a problem with the place
        // from which we are calling it.
        //
        // So follow the React convention for such functions. As with
        // the component names above, it is up to us to reserve names
        // of this form for functions which are actually hooks.
        //
        {
          selector: ["function", "variable"],
          filter:   {regex: "^use[A-Z]", match: true},
          format:   ["camelCase"],
        },
      ],
    },
  },

  // Check the properties of the renderer code that React relies on for
  // its implementation of hooks.
  //
  // In particular, the state associated with a call to a hook belongs
  // to the component instance and React relies on the calls occurring
  // in the same order each time it renders the component. It is fairly
  // easy to violate this assumption by introducing, for example, an
  // early return in the implementation of a component which happens
  // to precede a call to a hook.
  //
  // There is a similar issue with the values captured by functions
  // passed to some of the hooks. If we start referring to another
  // value from such a function and forget to adjust the dependency
  // array, then React may continue using the result of an earlier
  // invocation in circumstances where we expected it to call the
  // function again.
  //
  // Both are sufficiently common mistakes to warrant checking for them
  // as errors.
  //
  // Note that we only expect to have React code in the renderer
  // project, which includes the corresponding tests.
  //
  {
    files: renderer,
    plugins: {"react-hooks": {rules: hooks.rules}},
    rules: {
      "react-hooks/rules-of-hooks":  "error",
      "react-hooks/exhaustive-deps": "error",
    },
  },

  // Check the dependencies between the parts of the application.
  //
  // The TypeScript configurations establish what declarations are
  // initially available to the code in the respective parts of the
  // application. There is nothing in the TypeScript compiler, though,
  // that would prevent a file from importing a declaration from some
  // other part of the application simply by virtue of the declaration
  // belonging to that part.
  //
  // For example, a file in xi/shared could conceivably import something
  // from xi/main and, depending on what it imports, the compiler may
  // be quite happy to process the resulting program. As far as the
  // design of the application is concerned, we would have a problem
  // at the point where this dependency is introduced.
  //
  // We check such dependencies separately using the policy in
  // eslint/policy.mts.
  //
  // Note that the set of files to which we apply the boundary rule is
  // deliberately independent of the sets of files above. Say we add
  // another directory under xi/ and start writing code in it without
  // having made provisions for this directory in the dependency policy.
  // We want the boundary rule to complain about not being able to
  // establish where the file belongs.
  //
  // For this to happen, of course, the rule needs to be applied to the
  // file in the first place.
  //
  {
    files: ["xi/**/*.ts", "xi/**/*.tsx"],
    plugins: {xi: make_plugin (root, xi)},
    rules: {
      "xi/boundaries": "error",

      // There is another way in which a TypeScript file can cause a
      // declaration to become part of the program. A triple-slash
      // reference directive can, for example, bring a library's
      // ambient declarations into the program without there being
      // an import of that library anywhere in the file.
      //
      // Consider what this would mean in the case of xi/shared. We
      // went to some trouble above to arrange for this code to be
      // checked in an environment described by tsconfig.shared.json.
      // A reference directive in one of the files could conceivably
      // add declarations to this environment on which another shared
      // file could then come to depend.
      //
      // The boundary rule currently deals with dependencies expressed
      // by means of the module facilities of the language and we have
      // no particular need for reference directives in the application
      // at the moment.
      //
      // Disallow them so that the ambient declarations available to
      // the application remain a property of the TypeScript project.
      //
      "@typescript-eslint/triple-slash-reference": [
        "error",
        {path: "never", types: "never", lib: "never"},
      ],
    },
  },

  // The implementation of the core is supposed to be synchronous and
  // deterministic with respect to the values supplied to it.
  //
  // Consider what happens when we deliver an event to the state machine.
  // We would like to be able to establish what the machine will do with
  // the event by looking at the state it is currently in and at the
  // information carried by the event.
  //
  // Suppose, for example, that on receiving an event the machine needs
  // to decide whether a certain amount of time has elapsed. We could
  // obtain the current time in the implementation of this decision by
  // calling Date.now(). We would then have a decision whose outcome
  // depends on something that wasn't supplied to the machine.
  //
  // Apart from making the implementation somewhat more involved to
  // test, this would mean that we couldn't necessarily reproduce the
  // decision by supplying the machine with the same state and event
  // that it was originally given.
  //
  // The arrangement in Xi is that the part of the application delivering
  // information about the environment to the core obtains such values
  // before entering the core. From the core's point of view, the current
  // time is then just another piece of information supplied by its
  // caller.
  //
  // We get part of the way to enforcing this arrangement with the
  // boundary rule above. There are facilities available through the
  // language itself, though, which would allow us to introduce such
  // a dependency without importing anything.
  //
  // There is only so much we can reasonably check here. The idea is to
  // diagnose the more common ways in which we could inadvertently make
  // use of such a facility. In particular, we don't expect these rules
  // to constitute a proof that the core is deterministic.
  //
  {
    files: ["xi/main/core/**/*.ts"],
    rules: {
      // Disallow the global facilities for which we would otherwise
      // have no dependency to check.
      //
      // In the case of Date there are uses which would be perfectly
      // legitimate in the core. For example, if the caller supplies a
      // timestamp then constructing a Date from that timestamp doesn't
      // in itself introduce a dependency on the current time.
      //
      // We don't currently have any need to do this in the core and
      // it seems simpler to disallow the whole facility for now than
      // to try to distinguish between the various ways it can be used.
      //
      // The prohibition of Promise is motivated by a slightly different
      // aspect of the design. Once we enter the core to handle an
      // event, we expect to have finished handling it by the time the
      // call returns. We have no provisions for a computation in the
      // core to be suspended and resumed at some later point (see
      // the syntax checks below).
      //
      // Note that some of these names may already be unavailable in
      // the TypeScript project. We spell them out here so that their
      // availability to the core doesn't inadvertently change as a
      // result of a change to the declarations available to xi/main.
      //
      // We disallow globalThis since otherwise we could refer to some
      // of the restricted facilities by their property names on the
      // global object without referring to the corresponding global
      // variables.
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

        // There are provisions in the language for working with
        // promises without ever referring to Promise by name. For
        // example, all it takes to make a function return a promise
        // is to add async to its declaration.
        //
        // And we may even have a function that is declared async
        // whose implementation doesn't currently have anything
        // asynchronous to do. From its caller's point of view it
        // nevertheless has asynchronous semantics.
        //
        // Since the core is supposed to finish processing an event
        // before returning control to its caller, disallow declaring
        // functions with these semantics in the first place.
        //
        {selector: ":function[async=true]",
         message:  "the core is synchronous"},

        // Similarly, there is no point in the execution of the core
        // at which we expect to suspend a computation pending the
        // availability of some value.
        //
        // If a value needs to be obtained asynchronously, then the
        // runtime needs to make provisions for obtaining it and for
        // delivering it to the core once it becomes available.
        //
        // Note that checking for AwaitExpression covers the use of
        // await at the top level of a module as well.
        //
        {selector: "AwaitExpression",
         message:  "the core is synchronous"},

        // Note that the await in a for-await-of statement is
        // represented differently in the syntax tree. In this case
        // it is a property of the for-of statement and there needn't
        // be an AwaitExpression anywhere in the statement.
        //
        {selector: "ForOfStatement[await=true]",
         message:  "the core is synchronous"},

        // We do have use for Math in the core. In particular, there
        // is no problem with performing a calculation using the
        // facilities provided by Math if the result of the calculation
        // depends on the values supplied to it.
        //
        // The exception of interest to us here is Math.random().
        // From the point of view of the application, the state used
        // by this function is maintained somewhere outside of the
        // core and is inaccessible to it. So there is no way for a
        // caller to arrange for the core to make the same decision
        // by supplying it with the same input.
        //
        // If we ever need a random value in the core, then presumably
        // we will arrange for its caller to supply it in much the
        // same way as it supplies a timestamp.
        //
        // Note that we check the member expression here and not just
        // the call. For example, obtaining a reference to Math.random
        // and calling it sometime later would amount to the same
        // thing as calling it here.
        //
        // @@ This only catches member expressions where the object
        //    has the identifier Math and the property has the
        //    identifier random. In particular, Math["random"] and
        //    destructuring Math are currently unchecked. If this
        //    becomes an issue, we may need to examine uses of Math
        //    in a dedicated rule.
        //
        {selector: "MemberExpression[object.name='Math']" +
                   "[property.name='random']",
         message:  "the core is deterministic"},
      ],
    },
  },
  {
    // The declarations of the facilities from lzma that steam-user
    // makes use of.
    //
    // Note that in writing these declarations we are describing
    // entities that already exist in the implementations of the
    // respective libraries. In particular, changing the spelling of
    // a method in a declaration wouldn't have any effect on the
    // name under which the method is actually available at runtime.
    //
    // So leave the names as they are spelled by the library in
    // these declarations and continue to check the spelling of the
    // names in the interfaces we introduce ourselves.
    //
    files: ["vendor/*/src/**/*.d.ts"],
    rules: {
      "@typescript-eslint/naming-convention": "off",
    },
  }
);
