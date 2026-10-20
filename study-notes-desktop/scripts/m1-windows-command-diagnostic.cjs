// Fixed synthetic commands only: no user input, profiles or app launch.
const { spawnSync } = require('node:child_process')
const path = require('node:path')
const { cleanEnvironment } = require('../electron/restore-process')
const { buildPowerShellEncodedArgs } = require('app-builder-lib/out/node-module-collector/nodeModulesCollector')
const ps = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe')
const cases = [
  ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "Write-Output 'M1-SENTINEL'; exit 7"]],
  [ps, ['-NoProfile', '-NonInteractive', '-Command', "Write-Output 'M1-SENTINEL'; exit 7"]],
  ['cmd.exe', ['/d', '/c', 'echo M1-SENTINEL']],
  [process.execPath, ['-e', "console.log('M1-SENTINEL'); process.exitCode=7"]],
  [ps, buildPowerShellEncodedArgs(process.execPath, ['-e', "console.log('M1-SENTINEL'); process.exitCode=7"])],
  [ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from("Write-Output 'M1-SENTINEL'; exit 7", 'utf16le').toString('base64')]],
  [ps, ['-NoProfile', '-NonInteractive', '-Command', Buffer.from(buildPowerShellEncodedArgs(process.execPath, ['-e', "console.log('M1-SENTINEL'); process.exitCode=7"]).at(-1), 'base64').toString('utf16le')]]
]
for (const [command, args] of cases) {
  const value = spawnSync(command, args, { env: cleanEnvironment(), windowsHide: true, encoding: 'utf8', timeout: 5000 })
  console.log(JSON.stringify({ command, encoded: args.includes('-EncodedCommand'), status: value.status, stdout: value.stdout, stderr: value.stderr, error: value.error?.message }))
}
const scripts = [
  "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); Write-Output 'M1-SENTINEL'; exit 7",
  "& '" + process.execPath.replaceAll("'", "''") + "' '--version'; Write-Output 'M1-AFTER'; exit 7",
  Buffer.from(buildPowerShellEncodedArgs(process.execPath, ['--version']).at(-1), 'base64').toString('utf16le'),
  "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false); Write-Output 'M1-BEFORE'; & '" + process.execPath.replaceAll("'", "''") + "' '--version'; Write-Output 'M1-AFTER'; exit 7"
]
for (const script of scripts) {
  const value = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { env: cleanEnvironment(), windowsHide: true, encoding: 'utf8', timeout: 5000 })
  console.log(JSON.stringify({ script, status: value.status, stdout: value.stdout, stderr: value.stderr, error: value.error?.message }))
}
