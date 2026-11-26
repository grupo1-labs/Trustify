import AsyncStorage from '@react-native-async-storage/async-storage'
import * as SecureStore from 'expo-secure-store'

// App state goes to AsyncStorage. Secrets (device key, API token) go to expo-secure-store,
// which encrypts them with a key held by Android Keystore.

export async function loadJson<T>(key: string): Promise<T | null> {
  const text = await AsyncStorage.getItem(key)
  if (text === null) return null
  try {
    return JSON.parse(text) as T
  } catch {
    return null
  }
}

export const saveJson = (key: string, value: unknown) => AsyncStorage.setItem(key, JSON.stringify(value))
export const removeKey = (key: string) => AsyncStorage.removeItem(key)

export const loadSecret = (key: string) => SecureStore.getItemAsync(key)
export const saveSecret = (key: string, value: string) => SecureStore.setItemAsync(key, value)
export const removeSecret = (key: string) => SecureStore.deleteItemAsync(key)
