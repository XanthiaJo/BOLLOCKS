import js from "@eslint/js";
import globals from "globals";

export default [
  {
    ignores: ["data/**", "node_modules/**"],
  },
  js.configs.recommended,
  {
    files: ["src/**/*.js", "scripts/**/*.mjs", "test/**/*.js", "eslint.config.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.node,
      },
    },
    rules: {
      "no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_|^(req|res|u|e|err|ctx)$",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
        },
      ],
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    files: ["public/**/*.js"],
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "script",
      globals: {
        ...globals.browser,
        // Defined in layout.js, used across page scripts.
        mpFlashSaved: "readonly",
        mpOpenEditor: "readonly",
        mpScrollTo: "readonly",
        mpCloseEditor: "readonly",
        initSidebar: "readonly",
        initEdHeads: "readonly",
        rprofRow: "readonly",
        setupAcc: "readonly",
        draftFields: "readonly",
        fillFields: "readonly",
        trigList: "readonly",
        clearDirty: "readonly",
        renderMprofPicker: "readonly",
        // Defined in tts.js.
        ttsAuto: "readonly",
        // Defined in cardguided.js — guided card-authoring helpers shared
        // by the characters editor and the creation wizard.
        gpParse: "readonly",
        gpCompile: "readonly",
        gpStructured: "readonly",
        TRAIT_AXES: "readonly",
        traitDesc: "readonly",
        buildPersonalityUI: "readonly",
        gmParse: "readonly",
        gmCompile: "readonly",
        gmStructured: "readonly",
        buildRowsUI: "readonly",
        // Defined in badge.js — app-badge + sidebar unread counters.
        mpMarkSeen: "readonly",
        mpPaintUnread: "readonly",
      },
    },
    rules: {
      // Browser page scripts expose top-level functions for inline handlers.
      "no-unused-vars": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
    },
  },
  {
    // layout.js/tts.js/cardguided.js/badge.js define the shared globals —
    // allowed to declare them themselves.
    files: ["public/js/layout.js", "public/js/tts.js", "public/js/cardguided.js", "public/js/badge.js"],
    rules: {
      "no-redeclare": "off",
    },
  },
];
