import type { DeviceContext } from '@poa/protocol'
import * as Application from 'expo-application'
import * as Device from 'expo-device'
import * as Network from 'expo-network'
import { Platform } from 'react-native'

/** Context of this installation, registered with the device certificate. */
export async function deviceContext(): Promise<DeviceContext> {
  let connectivity: DeviceContext['connectivity'] = 'UNKNOWN'
  try {
    const state = await Network.getNetworkStateAsync()
    if (state.isConnected === false) connectivity = 'NONE'
    else if (state.type === Network.NetworkStateType.WIFI) connectivity = 'WIFI'
    else if (state.type === Network.NetworkStateType.CELLULAR) connectivity = 'CELLULAR'
  } catch {
    connectivity = 'UNKNOWN'
  }
  return {
    platform: Platform.OS === 'ios' ? 'ios' : 'android',
    osVersion: String(Device.osVersion ?? Platform.Version).slice(0, 64),
    appVersion: (Application.nativeApplicationVersion ?? '0.1.0').slice(0, 64),
    model: `${Device.manufacturer ?? ''} ${Device.modelName ?? 'unknown'}`.trim().slice(0, 128),
    connectivity,
  }
}
