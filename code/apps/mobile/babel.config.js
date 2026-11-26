// The React Native build of @metamask/connect-multichain loads its transport with dynamic import().
// In a development build Metro serves each of them as a separate async bundle, and the parallel loads
// fail with "Requiring unknown module". This plugin turns those imports into require() calls, so that
// Metro puts the modules in the main bundle, in development and in release alike.
const EAGER_IMPORTS = /^(?:@metamask\/|eciesjs$|ws$)/

function eagerMetaMaskImports({ types: t }) {
  return {
    name: 'poa-eager-metamask-imports',
    visitor: {
      CallExpression(path) {
        if (path.node.callee.type !== 'Import') return
        const [source] = path.node.arguments
        if (!t.isStringLiteral(source) || !EAGER_IMPORTS.test(source.value)) return
        // import('x') → Promise.resolve().then(() => require('x'))
        const resolved = t.callExpression(t.memberExpression(t.identifier('Promise'), t.identifier('resolve')), [])
        const load = t.arrowFunctionExpression([], t.callExpression(t.identifier('require'), [t.stringLiteral(source.value)]))
        path.replaceWith(t.callExpression(t.memberExpression(resolved, t.identifier('then')), [load]))
      },
    },
  }
}

module.exports = function (api) {
  api.cache(true)
  return { presets: ['babel-preset-expo'], plugins: [eagerMetaMaskImports] }
}
