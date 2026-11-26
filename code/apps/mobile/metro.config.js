// Metro configuration for MetaMask Connect EVM: Node.js built-in modules map to
// React Native-compatible shims or to an empty module, as its React Native quickstart requires.
const { getDefaultConfig } = require('expo/metro-config')
const path = require('path')

const config = getDefaultConfig(__dirname)
const emptyModule = path.resolve(__dirname, 'src/platform/empty-module.js')

config.resolver.extraNodeModules = {
  ...config.resolver.extraNodeModules,
  stream: require.resolve('readable-stream'),
  crypto: emptyModule,
  http: emptyModule,
  https: emptyModule,
  net: emptyModule,
  tls: emptyModule,
  zlib: emptyModule,
  os: emptyModule,
  dns: emptyModule,
  assert: emptyModule,
  url: emptyModule,
  path: emptyModule,
  fs: emptyModule,
}

// connect-multichain has a dynamic import of the Node.js `ws` package. Metro resolves it even
// though React Native uses the global WebSocket, so it resolves to a shim.
const wsShim = path.resolve(__dirname, 'src/platform/ws-shim.js')
const resolveRequest = config.resolver.resolveRequest
config.resolver.resolveRequest = (context, moduleName, platform) => {
  if (moduleName === 'ws') return { type: 'sourceFile', filePath: wsShim }
  return (resolveRequest ?? context.resolveRequest)(context, moduleName, platform)
}

module.exports = config
