// async-storage-stub.cjs — AsyncStorage over a Map on `globalThis.__mobileDraftsStore`, for unit tests of the phone app's
// modules (the real package lives only in mobile/node_modules). Mapped in by a resolve hook in the test.
const s = () => globalThis.__mobileDraftsStore;
exports.__esModule = true;
exports.default = {
    getAllKeys: async () => [...s().keys()],
    multiGet: async (keys) => keys.map((k) => [k, s().has(k) ? s().get(k) : null]),
    getItem: async (k) => (s().has(k) ? s().get(k) : null),
    setItem: async (k, v) => { s().set(k, String(v)); },
    removeItem: async (k) => { s().delete(k); },
};
