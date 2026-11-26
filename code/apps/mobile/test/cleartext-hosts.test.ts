import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { test } from 'node:test'

const plugin = createRequire(import.meta.url)('../plugins/cleartext-hosts.js') as {
  cleartextHosts: (env: Record<string, string | undefined>) => string[]
  networkSecurityConfig: (hosts: string[]) => string
}

test('cleartext HTTP is allowed only to the demo hosts and to the http:// API and RPC hosts', () => {
  assert.deepEqual(plugin.cleartextHosts({}), ['localhost', '127.0.0.1', '10.0.2.2', '192.168.77.1'])
  const hosts = plugin.cleartextHosts({
    EXPO_PUBLIC_API_URL: 'http://192.168.1.20:3000',
    EXPO_PUBLIC_RPC_URL: 'https://ethereum-sepolia-rpc.publicnode.com',
  })
  assert.ok(hosts.includes('192.168.1.20'))
  assert.ok(!hosts.includes('ethereum-sepolia-rpc.publicnode.com'))
  assert.deepEqual(plugin.cleartextHosts({ EXPO_PUBLIC_API_URL: 'not a url' }), plugin.cleartextHosts({}))
})

test('the network security config refuses cleartext by default and lists each allowed host', () => {
  const xml = plugin.networkSecurityConfig(['localhost', '192.168.77.1'])
  assert.match(xml, /<base-config cleartextTrafficPermitted="false" \/>/)
  assert.match(xml, /<domain-config cleartextTrafficPermitted="true">/)
  assert.match(xml, /<domain includeSubdomains="false">192\.168\.77\.1<\/domain>/)
  assert.equal(xml.match(/<domain /g)?.length, 2)
})
