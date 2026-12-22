// async-storage-stub.cjs — AsyncStorage over a Map on `globalThis.__mobileDraftsStore`, for unit tests of the phone app's
// modules (the real package lives only in mobile/node_modules). Mapped in by a resolve hook in the test.
// A test may set `globalThis.__mobileDraftsHook = async (op, key) => {}`: it runs first in every call (op is the method's
// name, key the storage key or undefined), so it can count calls, throw (a failing disk) or wait (a slow write).
const s = () => globalThis.__mobileDraftsStore;
const hook = (op, key) => (globalThis.__mobileDraftsHook ? globalThis.__mobileDraftsHook(op, key) : undefined);
exports.__esModule = true;
exports.default = {
    getAllKeys: async () => { await hook("getAllKeys"); return [...s().keys()]; },
    multiGet: async (keys) => { await hook("multiGet"); return keys.map((k) => [k, s().has(k) ? s().get(k) : null]); },
    getItem: async (k) => { await hook("getItem", k); return s().has(k) ? s().get(k) : null; },
    setItem: async (k, v) => { await hook("setItem", k); s().set(k, String(v)); },
    removeItem: async (k) => { await hook("removeItem", k); s().delete(k); },
};
