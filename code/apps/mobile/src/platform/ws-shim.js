// connect-multichain imports the Node.js `ws` package only when `window` is undefined.
// polyfills.ts defines `window`, so the native React Native WebSocket is used at runtime.
module.exports = { WebSocket: globalThis.WebSocket }
