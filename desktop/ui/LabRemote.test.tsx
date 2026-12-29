import { expect, open, test } from 'nsh/test'
import { canRunLab, labTerminalOutput } from './src/lab-remote-state'

test('remote command confirmation pins one OS and rejects a changed selected asset', async () => {
  const app = await open('./src/lab-remote-harness.tsx', { platform: 'macos' })
  await app.setViewport(450, 650)
  await app.press('id:lab-select-linux-01')
  await app.press('id:lab-select-win-01')
  await expect(app.press('id:lab-mode-terminal')).rejects.toMatchObject({ code: 'ERR_NSH_TEST_DISABLED' })
  await app.press('id:lab-mode-command')
  await app.press('id:lab-command-windows')
  await app.type('id:lab-command-input', 'Write-Output READY')
  await app.press('id:lab-preview')
  await app.waitFor('确认执行命令')
  expect(app.texts().some((line) => line.includes('192.0.2.12:22') && line.includes('星河队'))).toBe(true)
  expect(app.shows('command win-01 192.0.2.12 windows Write-Output READY')).toBe(false)
  await app.press('id:harness-update')
  await app.press('id:harness-confirm')
  await app.waitFor('比赛、权限或资产已变化，请重新核对目标')
  expect(app.shows('command win-01 192.0.2.12 windows Write-Output READY')).toBe(false)
  await app.press('id:lab-preview')
  await app.press('id:harness-confirm')
  await app.waitFor('command win-01 192.0.2.20 windows Write-Output READY')
})

for (const [action, end] of [['harness-leave', 'leaving the panel'], ['harness-revoke', 'role revocation']]) {
  test('single-machine native terminal closes on ' + end, async () => {
    const app = await open('./src/lab-remote-harness.tsx', { platform: 'macos' })
    await app.setViewport(820, 620)
    await app.press('id:lab-select-linux-01')
    await app.press('id:lab-mode-terminal')
    await app.waitFor('确认打开单机终端')
    expect(app.shows('terminal linux-01 192.0.2.11')).toBe(false)
    await app.press('id:harness-confirm')
    await app.waitFor('terminal linux-01 192.0.2.11')
    await app.waitFor('id:lab-terminal')
    await app.press('id:' + action)
    await app.waitFor('closed contest-a terminal-1')
    expect(app.shows('id:lab-terminal')).toBe(false)
    if (action === 'harness-revoke') {
      await app.waitFor('终端已关闭，请重新核对比赛、资产与岗位权限')
      await app.press('id:harness-revoke')
      await app.waitFor('撤销终端权限')
      expect(app.shows('id:lab-terminal')).toBe(false)
      expect(app.texts().filter(line => line === 'closed contest-a terminal-1').length).toBe(1)
    }
  })
}

test('only authorized operators can remove one approved asset after revision confirmation', async () => {
  const app = await open('./src/lab-remote-harness.tsx', { platform: 'macos' })
  expect(app.shows('id:lab-remove-win-01')).toBe(false)
  await app.press('id:harness-manage')
  await app.press('id:lab-remove-win-01')
  await app.waitFor('确认移除已批准资产')
  await app.press('id:harness-revision')
  await app.press('id:harness-confirm')
  await app.waitFor('比赛或资产清单已变化，请刷新后重新编辑')
  expect(app.shows('id:lab-select-win-01')).toBe(true)
  await app.press('id:lab-remove-win-01')
  await app.press('id:harness-confirm')
  await app.waitFor('workstations/lab assets 6 linux-01')
  expect(app.shows('id:lab-select-win-01')).toBe(false)
  expect(app.shows('id:lab-select-linux-01')).toBe(true)
})

test('pane restricts terminal and transfer modes to individual role grants', () => {
  const permissions = { terminal: false, command: true, distribute: true, collect: false, manage: true }
  expect(canRunLab('command', permissions)).toBe(true)
  expect(canRunLab('connect', permissions)).toBe(false)
  expect(canRunLab('terminal', permissions)).toBe(false)
  expect(canRunLab('upload', permissions)).toBe(true)
  expect(canRunLab('download', permissions)).toBe(false)
})

test('terminal strips remote clipboard and link sequences across stream chunks', () => {
  const display = labTerminalOutput()
  expect(display('hi\x1b')).toBe('hi')
  expect(display(']52;c;not-copied\x1b')).toBe('')
  expect(display('\\there\x1b[32m')).toBe('there\x1b[32m')
  expect(display('\x9d8;;https://example.test\x07text')).toBe('text')
})
