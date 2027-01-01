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
        H: "readonly",
        api: "readonly",
        get: "readonly",
        esc: "readonly",
        $: "readonly",
        numIn: "readonly",
        connOpts: "readonly",
        fileToB64: "readonly",
        edLockView: "readonly",
        syncAppendBoxes: "readonly",
        pickMProf: "readonly",
        mprofOpts: "readonly",
        profileEditor: "readonly",
        syncProfileSel: "readonly",
        THEMES: "readonly",
        setTheme: "readonly",
        mpFlashSaved: "readonly",
        mpSettingsTabs: "readonly",
        mpCrumbs: "readonly",
        mpCrumbHtml: "readonly",
        epOpts: "readonly",
        epField: "readonly",
        mpDialog: "readonly",
        mpConfirm: "readonly",
        mpPrompt: "readonly",
        mpAlert: "readonly",
        pgroupHtml: "readonly",
        initEditorPage: "readonly",
        collapseGroups: "readonly",
        collapsePanel: "readonly",
        mpScrollTo: "readonly",
        initSidebar: "readonly",
        initEdHeads: "readonly",
        edSetEditing: "readonly",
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
        initHead: "readonly",
        fillSel: "readonly",
        // Defined in characters.js — persona/merge mode toggles + wizard.
        setPMode: "readonly",
        setMMode: "readonly",
        openWizard: "readonly",
        wzCancel: "readonly",
        // Defined in connection.js — the model pick + endpoint list fetch.
        fetchModels: "readonly",
        pickModel: "readonly",
        // Defined in tldr.js — the picked connection's ceiling readout.
        ceilTxt: "readonly",
      },
    },
    rules: {
      // Browser page scripts expose top-level functions for inline handlers.
      "no-unused-vars": "off",
      "no-empty": ["error", { allowEmptyCatch: true }],
      // Dialogs render through mpDialog/mpPrompt/mpConfirm/mpAlert — never native.
      "no-alert": "error",
    },
  },
  {
    // The chat page is split across app.js + feature files which share
    // top-level state through script-scope globals.
    files: ["public/js/{app,msglist,composer,debug,roomopt,emoji}.js"],
    languageOptions: {
      globals: {
        // Declared in app.js — shared state + helpers.
        esc: "readonly",
        api: "readonly",
        get: "readonly",
        room: "writable",
        roomIsOwner: "writable",
        roomMembers: "writable",
        allCards: "writable",
        me: "writable",
        chatTabCur: "writable",
        LOG_TAB: "readonly",
        meId: "writable",
        persona: "writable",
        loadRoom: "readonly",
        // Declared in the chat feature files.
        typing: "readonly",
        renderTyping: "readonly",
        noteTyping: "readonly",
        cmdFilter: "readonly",
        lastTypePing: "writable",
        newBelow: "writable",
        hasMore: "writable",
        updateMoreBtn: "readonly",
        addMsg: "readonly",
        updMsg: "readonly",
        loadOlder: "readonly",
        loadPlog: "readonly",
        renderToks: "readonly",
        renderWorld: "readonly",
        renderMProf: "readonly",
        renderCProf: "readonly",
        syncMemAct: "readonly",
        sysHidden: "readonly",
        clearRegenMark: "readonly",
        selOn: "writable",
        selToggle: "readonly",
        notLatest: "writable",
        jumpMsg: "readonly",
        imgClear: "readonly",
      },
    },
  },
  {
    // layout.js/tts.js/cardguided.js/badge.js define the shared globals —
    // allowed to declare them themselves. The chat files likewise declare
    // the globals in the scoped block above.
    files: [
      "public/js/layout.js",
      "public/js/tts.js",
      "public/js/cardguided.js",
      "public/js/badge.js",
      "public/js/app.js",
      "public/js/msglist.js",
      "public/js/composer.js",
      "public/js/debug.js",
      "public/js/roomopt.js",
    ],
    rules: {
      "no-redeclare": "off",
    },
  },
];
