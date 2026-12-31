// ============================================
// mcode Bridge（Tauri 桌面端本地桥生命周期）
// ============================================

import { invoke } from '@tauri-apps/api/core'
import { isTauri } from '../utils/tauri'

export interface McodeBridgeStatus {
  running: boolean
  healthy: boolean
  url?: string
  pid?: number
}

export interface StartMcodeBridgeParams {
  port?: number
  dataDir?: string
  workspace?: string
  profile?: string
  mcodeBin?: string
  bridgeScript?: string
  envVars?: Record<string, string>
}

export async function startMcodeBridge(params: StartMcodeBridgeParams = {}): Promise<McodeBridgeStatus> {
  if (!isTauri()) {
    throw new Error('mcode bridge lifecycle is only available in the desktop app')
  }
  return invoke<McodeBridgeStatus>('start_mcode_bridge', {
    port: params.port,
    dataDir: params.dataDir,
    workspace: params.workspace,
    profile: params.profile,
    mcodeBin: params.mcodeBin,
    bridgeScript: params.bridgeScript,
    envVars: params.envVars,
  })
}

export async function stopMcodeBridge(): Promise<void> {
  if (!isTauri()) return
  await invoke('stop_mcode_bridge')
}

export async function checkMcodeBridge(port?: number): Promise<McodeBridgeStatus> {
  if (!isTauri()) {
    return { running: false, healthy: false }
  }
  return invoke<McodeBridgeStatus>('check_mcode_bridge', { port })
}
