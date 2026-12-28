// Page-eval smoke net: runs each page's scripts in <script> order inside a
// strict sandbox — DOM objects are universal stubs, but undeclared
// identifiers throw. Catches the class of bug that once shipped: a
// window.* helper used before its assignment killed the whole script,
// leaving skeleton UI with no chats and no errors a curl can see.
// ReferenceError in a script → the test names file + global to stub/fix.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const PUB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'public');

// Universal "anything goes" stub — callable, constructible, any property
// reads itself back. Stands in for every DOM node/browser API the scripts
// touch during eval; semantic behavior is not what this test checks.
const any = new Proxy(function () {}, {
    get(t, k) {
        if (k === Symbol.toPrimitive) return () => '';
        if (k === Symbol.iterator) return function* () {};
        if (k === 'then') return undefined; // await any → any (not thenable)
        return any;
    },
    set: () => true,
    has: () => true,
    apply: () => any,
    construct: () => any,
});

// The DOM/BOM globals frontend scripts may legitimately touch at eval
// time. NOT a catch-all: an identifier missing here throws in the vm —
// that ReferenceError is the signal this test exists for.
function makeSandbox() {
    const base = {
        console,
        // no-op timers — real ones would keep the test's event loop alive
        setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {}, queueMicrotask: () => {},
        fetch: () => new Promise(() => {}), // pending forever — callbacks never fire
        localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} },
        sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {}, clear: () => {} },
        document: any, navigator: any, screen: any, history: any,
        location: { href: '/', pathname: '/', hash: '', assign: () => {}, replace: () => {}, reload: () => {} },
        alert: () => {}, confirm: () => true, prompt: () => null,
        addEventListener: () => {}, removeEventListener: () => {},
        requestAnimationFrame: () => 0, cancelAnimationFrame: () => {},
        matchMedia: () => ({ matches: false, addEventListener: () => {} }),
        getComputedStyle: () => any,
        EventSource: class { constructor() { this.readyState = 0; } close() {} },
        WebSocket: class { constructor() { this.readyState = 0; } close() {} send() {} },
        MutationObserver: class { observe() {} disconnect() {} takeRecords() { return []; } },
        ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
        IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
        PerformanceObserver: class { observe() {} disconnect() {} },
        URL, URLSearchParams, FormData, Blob, File, FileReader: any, Image: any,
        Audio: any, AudioContext: any, MediaRecorder: any, MediaSource: any,
        speechSynthesis: any, SpeechRecognition: any, webkitSpeechRecognition: any,
        DOMParser: any, XMLHttpRequest: any, Worker: any, MessageChannel: any,
        indexedDB: any, caches: any, crypto: any, performance,
        visualViewport: any, customElements: any,
        open: () => any, print: () => {}, scrollTo: () => {}, focus: () => {}, blur: () => {},
        innerWidth: 1024, innerHeight: 768, devicePixelRatio: 1,
        btoa: s => Buffer.from(String(s), 'binary').toString('base64'),
        atob: s => Buffer.from(String(s), 'base64').toString('binary'),
    };
    base.window = base.self = base.top = base.parent = base;
    return base;
}

// <script> tags in order — src'ed files plus inline bodies (login.html is
// self-contained inline). Modules are skipped: the app ships plain scripts.
function pageScripts(htmlPath) {
    const html = fs.readFileSync(htmlPath, 'utf8');
    const out = [];
    const re = /<script([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
        const attrs = m[1];
        if (/\btype\s*=\s*["']module["']/i.test(attrs)) continue;
        const src = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i)?.[1];
        if (src) out.push({ name: src, code: fs.readFileSync(path.join(PUB, src), 'utf8') });
        else if (m[2].trim()) out.push({ name: `${path.basename(htmlPath)} (inline)`, code: m[2] });
    }
    return out;
}

describe('frontend script eval order', () => {
    const pages = fs.readdirSync(PUB).filter(f => f.endsWith('.html'));
    for (const page of pages) {
        test(page, () => {
            const sandbox = vm.createContext(makeSandbox());
            for (const s of pageScripts(path.join(PUB, page)))
                assert.doesNotThrow(
                    () => vm.runInContext(s.code, sandbox, { filename: `${page} → ${s.name}` }),
                    `${page} → ${s.name} threw during eval`);
            // layout.js's shared helpers must be assigned by eval end —
            // every page loads it first by convention.
            if (pageScripts(path.join(PUB, page)).some(s => s.name.endsWith('layout.js')))
                for (const g of ['get', 'api', 'esc', 'H'])
                    assert.equal(typeof sandbox[g], 'function', `${page}: window.${g} missing after eval`);
        });
    }
});
