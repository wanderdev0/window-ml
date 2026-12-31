// A task's output with its line times turned off: the toggle stays, and the gutter goes. Turned on again at the end: the
// setting is one signal for every tile on the page.
export default async ({ tile, shot }) => {
    await tile.locator(".task-out-times").click();
    await shot("times-off");
    await tile.locator(".task-out-times").click();
};
