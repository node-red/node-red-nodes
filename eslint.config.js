// ESLint flat config for node-red-nodes.
// Ported from the old .jshintrc: each rule notes the jshint option or warning it replaces.
const globals = require("globals");
const stylistic = require("@stylistic/eslint-plugin");
const html = require("eslint-plugin-html");

const useStrict = "ExpressionStatement[directive='use strict']";

module.exports = [
    {
        ignores: ["**/node_modules/**", "coverage/**"]
    },
    {
        name: "node-red-nodes/js",
        files: ["**/*.js"],
        plugins: {
            "@stylistic": stylistic
        },
        languageOptions: {
            ecmaVersion: 2020,          // esversion: 11
            sourceType: "commonjs",
            globals: {
                ...globals.node         // node: true
            }
        },
        linterOptions: {
            reportUnusedDisableDirectives: "error"
        },
        rules: {
            // Options set in .jshintrc
            "curly": ["error", "all"],                      // curly (W116)
            "no-extend-native": "error",                    // freeze (W121)
            "guard-for-in": "error",                        // forin (W089)
            "wrap-iife": ["error", "any"],                  // immed (W062)
            "no-irregular-whitespace": ["error", {          // nonbsp (W125), checked in strings and comments too
                skipStrings: false,
                skipComments: false,
                skipRegExps: false,
                skipTemplates: false
            }],
            // Relaxed by .jshintrc, so not enabled here: asi, eqnull, loopfunc, shadow, sub, proto
            // Not ported: W040 (`this` in a strict mode function). no-invalid-this flags the usual
            // Node-RED pattern `node.on("input", function () { this... })`, which is valid at runtime.

            // Warnings jshint always gives
            "no-unused-expressions": ["error", {            // W030
                allowShortCircuit: false,
                allowTernary: false,
                allowTaggedTemplates: false
            }],
            "@stylistic/no-extra-semi": "error",            // W032
            "@stylistic/operator-linebreak": ["error", "after", { overrides: { ":": "ignore" } }], // W014
            "@stylistic/comma-style": ["error", "last"],    // W014 + I001 (laxcomma)
            "@stylistic/new-parens": "error",               // W058
            "@stylistic/no-floating-decimal": "error",      // W008, W047
            "block-scoped-var": "error",                    // W038
            "no-inner-declarations": ["error", "functions", { blockScopedFunctions: "disallow" }], // W082
            "accessor-pairs": "error",                      // W078
            "no-dupe-keys": "error",                        // W075
            "no-dupe-class-members": "error",               // W075
            "no-cond-assign": ["error", "except-parens"],   // W084
            "no-fallthrough": "error",                      // W086
            "no-unreachable": "error",                      // W027
            "use-isnan": "error",                           // W019
            "no-eval": "error",                             // W061
            "no-implied-eval": "error",                     // W066
            "no-new-func": "error",                         // W054
            "no-new-wrappers": "error",                     // W053
            "no-array-constructor": "error",                // W009
            "no-object-constructor": "error",               // W010
            "no-debugger": "error",                         // W087
            "no-undef-init": "error",                       // W080
            "no-multi-assign": ["error", { ignoreNonDeclaration: true }], // W120
            "valid-typeof": "error",                        // W122
            "no-sparse-arrays": "error",                    // W128
            "no-unsafe-negation": "error",                  // W018 (in, instanceof; comparisons are in no-restricted-syntax)
            "no-func-assign": "error",                      // W021
            "no-class-assign": "error",                     // W021
            "no-const-assign": "error",                     // E013
            "no-ex-assign": "error",                        // W022
            "no-return-assign": ["error", "except-parens"], // W093
            "no-multi-str": "error",                        // W043
            "no-delete-var": "error",                       // W051
            "no-with": "error",                             // W085
            "require-yield": "error",                       // W124
            "no-iterator": "error",                         // W103
            "no-script-url": "error",                       // W107
            "no-undef": "error",                            // W117
            "no-restricted-syntax": ["error",
                {   // W001
                    selector: "Property[key.name='hasOwnProperty'], AssignmentExpression > MemberExpression.left[property.name='hasOwnProperty']",
                    message: "'hasOwnProperty' is a really bad name."
                },
                {   // W018
                    selector: "BinaryExpression[operator=/^(==|!=|===|!==|<|>|<=|>=)$/] > UnaryExpression.left[operator='!'], UnaryExpression[operator='!'] > BinaryExpression.argument[operator=/^(==|!=|===|!==|<|>|<=|>=)$/]",
                    message: "Confusing use of '!'."
                },
                {   // W006
                    selector: "BinaryExpression[operator='-'] > UnaryExpression.right[operator='-'], BinaryExpression[operator='-'] > UpdateExpression.right[operator='--'][prefix=true]",
                    message: "Confusing minuses."
                },
                {   // W007
                    selector: "BinaryExpression[operator='+'] > UnaryExpression.right[operator='+'], BinaryExpression[operator='+'] > UpdateExpression.right[operator='++'][prefix=true]",
                    message: "Confusing plusses."
                },
                {   // W034
                    selector: `${useStrict} ~ * :function > BlockStatement > ${useStrict}, ${useStrict} ~ :function > BlockStatement > ${useStrict}`,
                    message: "Unnecessary directive \"use strict\"."
                },
                {   // W057
                    selector: "NewExpression > FunctionExpression.callee",
                    message: "Weird construction. Is 'new' necessary?"
                }
            ]
        }
    },
    {
        // Formatting rules ported from the old .jscsrc (jscs only ran on `grunt style`, never in npm test).
        // Also applied to the editor scripts in the .html files.
        files: ["**/*.js", "**/*.html"],
        rules: {
            "@stylistic/indent": ["error", 4, { SwitchCase: 1 }],                   // validateIndentation: 4
            "@stylistic/no-tabs": "error",                                         // disallowTabs
            "@stylistic/no-mixed-spaces-and-tabs": "error",                        // disallowMixedSpacesAndTabs
            "@stylistic/no-multi-spaces": ["error", { ignoreEOLComments: true }],  // disallowMultipleSpaces
            "@stylistic/no-trailing-spaces": "error",                              // disallowTrailingWhitespace
            "@stylistic/keyword-spacing": "error",                                 // requireSpaceAfterKeywords
            "@stylistic/space-before-blocks": "error",                             // requireSpaceBeforeBlockStatements, requireSpacesInFunction
            "@stylistic/semi-spacing": "error",                                    // requireSpacesInForStatement
            "@stylistic/max-len": ["error", { code: 280 }]                         // maximumLineLength: 280
            // disallowNewlineBeforeBlockStatements is not ported: brace-style would also flag
            // the `}` / `else {` on the next line style used throughout the repo
        }
    },
    {
        // Vendored third party code keeps its own formatting
        files: [
            "hardware/Arduino/lib/**",
            "hardware/pigpiod/js-pigpio/**",
            "hardware/wemo/lib/**",
            "test/social/pushbullet/data.js"
        ],
        rules: {
            "@stylistic/indent": "off",
            "@stylistic/no-tabs": "off",
            "@stylistic/no-mixed-spaces-and-tabs": "off",
            "@stylistic/no-multi-spaces": "off",
            "@stylistic/no-trailing-spaces": "off",
            "@stylistic/keyword-spacing": "off",
            "@stylistic/space-before-blocks": "off",
            "@stylistic/semi-spacing": "off",
            "@stylistic/max-len": "off"
        }
    },
    {
        // TODO: block scoped vars are notorious bug sources and these files should be improved.
        // Silencing lint for now. Remove a file from this list once it passes block-scoped-var.
        files: [
            "hardware/pigpiod/pi-gpiod.js",
            "hardware/wemo/lib/wemo.js",
            "social/prowl/57-prowl.js",
            "social/twilio/56-twilio.js",
            "social/twitter/27-twitter.js",
            "social/xmpp/92-xmpp.js",
            "utility/daemon/daemon.js"
        ],
        rules: {
            "block-scoped-var": "off"
        }
    },
    {
        // test/.jshintrc: mocha globals, and should.js style assertions like `x.should.be.true;`
        files: ["test/**/*.js"],
        languageOptions: {
            globals: {
                ...globals.mocha
            }
        },
        rules: {
            "no-unused-expressions": "off",                 // expr: true
            "no-restricted-properties": ["error",           // not in jshint: catch a forgotten .only
                { object: "describe", property: "only", message: "Remove .only before committing, it skips every other test." },
                { object: "context", property: "only", message: "Remove .only before committing, it skips every other test." },
                { object: "it", property: "only", message: "Remove .only before committing, it skips every other test." },
                { object: "specify", property: "only", message: "Remove .only before committing, it skips every other test." }
            ]
        }
    }
];

// The editor code in the node .html files: the same rules as the .js files, run by
// eslint-plugin-html on each <script type="text/javascript"> (text/html templates are skipped).
// It runs in the browser, so browser and jQuery globals plus RED instead of the Node globals.
const js = module.exports.find((block) => block.name === "node-red-nodes/js");
module.exports.push({
    name: "node-red-nodes/html",
    files: ["**/*.html"],
    plugins: {
        ...js.plugins,
        html
    },
    languageOptions: {
        ecmaVersion: 2020,
        sourceType: "script",
        globals: {
            ...globals.browser,
            ...globals.jquery,
            RED: "readonly"
        }
    },
    rules: {
        ...js.rules,
        // Not in jshint: every node's editor script runs in the same page, so a top-level var or
        // function is a page global that any other node can clash with. Wrap it in an IIFE.
        "no-implicit-globals": "error"
    }
});
module.exports.push({
    // The sensehat simulator's own browser page, not editor code: its globals stay in that page
    files: ["hardware/sensehatsim/public/index.html"],
    rules: {
        "no-implicit-globals": "off"
    }
});
