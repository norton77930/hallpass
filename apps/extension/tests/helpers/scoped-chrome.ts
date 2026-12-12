import { AsyncLocalStorage } from "node:async_hooks";

/**
 * The worker reaches the browser through the global `chrome`, and a composed runtime is never stopped, so
 * the work one test's runtime still has in flight (a redraw queued behind a storage read, a timer) would
 * land on whichever test's stub `chrome` is the global by then (#115; the first case was T1008, 99ffed3).
 *
 * `bindChromeToTest` makes the stub the store of the async context its test installed it in: what that
 * test's runtime starts, whenever it runs, keeps reaching that test's stub and no other. Install it in the
 * test itself or in a synchronous `beforeEach`, before the first `await` - the binding is the async context
 * the call runs in, and an `await` first would hand it to a continuation the runner never reads. Each file
 * keeps its own fake: only which stub the global `chrome` answers with is shared.
 *
 * `latestChrome` answers code running outside any test's context (a file-level `afterAll`, say).
 */
const chromeOfContext = new AsyncLocalStorage<object>();
let latestChrome: object | undefined;

function currentChrome(): object | undefined {
  return chromeOfContext.getStore() ?? latestChrome;
}

const chromeByContext = new Proxy(
  {},
  {
    get: (_target, key) => {
      const stub = currentChrome();
      return stub === undefined ? undefined : Reflect.get(stub, key);
    },
    set: (_target, key, value) => {
      const stub = currentChrome();
      return stub === undefined ? false : Reflect.set(stub, key, value);
    },
    has: (_target, key) => {
      const stub = currentChrome();
      return stub !== undefined && Reflect.has(stub, key);
    },
  },
);

/** Makes `stub` the global `chrome` for the calling test, and for everything that test's code starts. */
export function bindChromeToTest(stub: object): void {
  latestChrome = stub;
  chromeOfContext.enterWith(stub);
  (globalThis as { chrome?: unknown }).chrome = chromeByContext;
}
