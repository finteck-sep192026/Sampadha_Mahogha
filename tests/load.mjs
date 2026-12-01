// Loads the portal's browser scripts into a Node sandbox so their pure functions can be tested.
//
// The scripts are plain globals written for a page: they touch document, window, Api and each
// other at load time. Nothing here needs those to work, only to exist, so every name a script
// asks for that is not defined becomes a stub that accepts any call. The functions under test
// (parsers, date and money helpers) do not use the stubs.
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const SITE = resolve(import.meta.dirname, '..', 'Sampadha-v2');

// Callable, constructible, and every property is itself: document.querySelector('#x').addEventListener(…)
function stub() {
  const target = function () {};
  const proxy = new Proxy(target, {
    get: (_, key) =>
      key === Symbol.toPrimitive ? () => '' : key === 'then' ? undefined : key === Symbol.iterator ? undefined : proxy,
    apply: () => proxy,
    construct: () => proxy,
    set: () => true,
    has: () => true,
  });
  return proxy;
}

// load('research-reports.js', 'multi-quick-input.js') → get('quickParseLeg'), run('1 + 1')
export function load(...files) {
  // window keeps what a script assigns to it (window.Api = …) and stubs everything else.
  const kept = {},
    anything = stub(),
    globals = {
      window: new Proxy(kept, {
        get: (target, key) => (key in target ? target[key] : anything),
        set: (target, key, value) => ((target[key] = value), true),
        has: () => true,
      }),
    };
  for (let attempt = 0; attempt < 200; attempt++) {
    const context = vm.createContext({ console, Intl, Date, Math, JSON, Number, String, ...globals });
    try {
      for (const file of files)
        vm.runInContext(readFileSync(resolve(SITE, file), 'utf8'), context, { filename: file });
      const run = (code) => vm.runInContext(code, context);
      return { run, get: (name) => run(name) };
    } catch (error) {
      const missing = error instanceof Error || error?.name === 'ReferenceError'
        ? /^(\S+) is not defined$/.exec(error.message)?.[1]
        : null;
      if (error?.name !== 'ReferenceError' || !missing || missing in globals) throw error;
      globals[missing] = stub();
    }
  }
  throw new Error('Too many undefined names while loading ' + files.join(', '));
}
