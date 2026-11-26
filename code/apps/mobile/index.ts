// Entry point. react-native-get-random-values must be the first import: MetaMask Connect,
// viem and @noble/curves read crypto.getRandomValues when they load.
import 'react-native-get-random-values'
import './src/platform/polyfills'
import 'expo-router/entry'
