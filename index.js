/**
 * Deepy 余额：Host 半边。
 * 负责两件事：
 * 1. 声明插件配置 followModel（是否跟随当前模型供应商切换余额），供插件详情页的配置表单读写；
 * 2. 拉起本机余额代理进程 balance-helper.cjs（127.0.0.1:18769），
 *    由它去查第三方模型供应商的余额。DeepSeek 官方账户余额仍由 Client 的 remote.account 读取。
 */
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import Schema from '@deepseek-ai/schemastery'

const HELPER_PORT = 18769
const HELPER_PATH = fileURLToPath(new URL('./balance-helper.cjs', import.meta.url))

/**
 * 插件配置。followModel 是 volatile 字段：改动只更新引用并通知客户端，不重启插件。
 */
export const Config = Schema.object({
  followModel: Schema.boolean()
    .default(true)
    .description('余额胶囊跟随当前会话的模型供应商切换；关闭后固定显示 DeepSeek 官方账户余额。')
    .volatile(),
})

async function helperAlive() {
  try {
    const response = await fetch('http://127.0.0.1:' + HELPER_PORT + '/ping', { signal: AbortSignal.timeout(1500) })
    return response.ok
  } catch {
    return false
  }
}

async function ensureHelper() {
  if (await helperAlive()) return
  try {
    const child = spawn(process.execPath, [HELPER_PATH], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    })
    child.unref()
  } catch {
    // 拉不起来就只显示 DeepSeek 官方账户余额
  }
}

export function apply() {
  void ensureHelper()
}
