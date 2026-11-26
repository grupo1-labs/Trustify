// Cleartext HTTP only to the hosts of the demo, never to any other host. The API and Metro run on the laptop
// without TLS: through `adb reverse` (localhost), from the emulator (10.0.2.2) and on the team hotspot
// (192.168.77.1). The hosts of EXPO_PUBLIC_API_URL and EXPO_PUBLIC_RPC_URL are added when they are http://
// at prebuild time. Everything else, the public RPC included, must be HTTPS.
const fs = require('node:fs')
const path = require('node:path')

const DEMO_HOSTS = ['localhost', '127.0.0.1', '10.0.2.2', '192.168.77.1']

/** The hosts that may be reached over cleartext HTTP. */
function cleartextHosts(env = process.env) {
  const hosts = new Set(DEMO_HOSTS)
  for (const name of ['EXPO_PUBLIC_API_URL', 'EXPO_PUBLIC_RPC_URL']) {
    if (!URL.canParse(env[name] ?? '')) continue
    const url = new URL(env[name])
    if (url.protocol === 'http:') hosts.add(url.hostname.replace(/^\[(.*)\]$/, '$1'))
  }
  return [...hosts]
}

/** res/xml/network_security_config.xml: HTTPS everywhere except the listed hosts. */
function networkSecurityConfig(hosts) {
  const domains = hosts.map((host) => `    <domain includeSubdomains="false">${host}</domain>`).join('\n')
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<network-security-config>',
    '  <base-config cleartextTrafficPermitted="false" />',
    '  <domain-config cleartextTrafficPermitted="true">',
    domains,
    '  </domain-config>',
    '</network-security-config>',
    '',
  ].join('\n')
}

function withCleartextHosts(config) {
  const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins')
  config = withDangerousMod(config, [
    'android',
    (config) => {
      const dir = path.join(config.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res', 'xml')
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'network_security_config.xml'), networkSecurityConfig(cleartextHosts()))
      return config
    },
  ])
  return withAndroidManifest(config, (config) => {
    const application = config.modResults.manifest.application[0]
    application.$['android:networkSecurityConfig'] = '@xml/network_security_config'
    return config
  })
}

module.exports = withCleartextHosts
module.exports.cleartextHosts = cleartextHosts
module.exports.networkSecurityConfig = networkSecurityConfig
