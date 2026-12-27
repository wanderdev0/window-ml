// react-snapshot-stub.cjs — `useSyncExternalStore` as a plain read of the snapshot, for unit tests of the phone app's
// settings modules (React lives only in mobile/node_modules). Mapped in by a resolve hook in the test.
exports.__esModule = true;
exports.useSyncExternalStore = (subscribe, snapshot) => snapshot();
