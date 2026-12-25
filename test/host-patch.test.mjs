import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  readConsent,
  saveConsent,
  detectPatchStatus,
  maybePromptOnActivate
} from '../plugin/src/host-patch.mjs'

test('saveConsent and readConsent persist allowed/declined decisions', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cost-hub-consent-'))
  try {
    const consentPath = join(dir, 'patch-consent.json')
    assert.equal(readConsent(consentPath), null)

    saveConsent('declined', consentPath, 'darwin')
    assert.equal(readConsent(consentPath), 'declined')

    saveConsent('allowed', consentPath, 'win32')
    assert.equal(readConsent(consentPath), 'allowed')

    assert.throws(() => saveConsent('maybe', consentPath))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('detectPatchStatus accurately reports macOS installed and uninstalled states', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cost-hub-status-'))
  try {
    const appDir = join(dir, 'Orca.app')
    const rendererDir = join(appDir, 'Contents', 'Resources', 'app.asar.unpacked', 'out', 'renderer')
    const patchDir = join(dir, 'repo', 'host-patch')
    mkdirSync(rendererDir, { recursive: true })
    mkdirSync(patchDir, { recursive: true })
    writeFileSync(join(patchDir, 'relaunch.sh'), '#!/usr/bin/env bash\n')
    writeFileSync(join(rendererDir, 'index.html'), '<html><head></head></html>')

    const before = detectPatchStatus({
      platform: 'darwin',
      env: { ORCA_APP: appDir },
      repoRoot: join(dir, 'repo'),
      consentPath: join(dir, 'patch-consent.json')
    })
    assert.equal(before.supported, true)
    assert.equal(before.installed, false)
    assert.equal(before.available, true)
    assert.equal(before.decision, null)

    writeFileSync(join(rendererDir, 'index.html'), '<html><script id="orca-cost-hud"></script></html>')
    const after = detectPatchStatus({
      platform: 'darwin',
      env: { ORCA_APP: appDir },
      repoRoot: join(dir, 'repo'),
      consentPath: join(dir, 'patch-consent.json')
    })
    assert.equal(after.installed, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('detectPatchStatus reports unavailable script when installed as standalone plugin dir', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cost-hub-standalone-'))
  try {
    const appDir = join(dir, 'Orca.app')
    const rendererDir = join(appDir, 'Contents', 'Resources', 'app.asar.unpacked', 'out', 'renderer')
    mkdirSync(rendererDir, { recursive: true })
    writeFileSync(join(rendererDir, 'index.html'), '<html></html>')

    const status = detectPatchStatus({
      platform: 'darwin',
      env: { ORCA_APP: appDir },
      repoRoot: join(dir, 'empty-repo'),
      consentPath: join(dir, 'patch-consent.json')
    })
    assert.equal(status.supported, true)
    assert.equal(status.installed, false)
    assert.equal(status.available, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('maybePromptOnActivate re-prompts macOS on update when already allowed and keeps consent when postponed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cost-hub-reapply-mac-'))
  try {
    const appDir = join(dir, 'Orca.app')
    const rendererDir = join(appDir, 'Contents', 'Resources', 'app.asar.unpacked', 'out', 'renderer')
    const patchDir = join(dir, 'repo', 'host-patch')
    const consentPath = join(dir, 'patch-consent.json')
    mkdirSync(rendererDir, { recursive: true })
    mkdirSync(patchDir, { recursive: true })
    writeFileSync(join(patchDir, 'relaunch.sh'), '#!/usr/bin/env bash\n')
    writeFileSync(join(rendererDir, 'index.html'), '<html><head></head></html>')
    saveConsent('allowed', consentPath, 'darwin')

    let seenMode = null
    let applied = 0
    const res = await maybePromptOnActivate({}, {
      platform: 'darwin',
      env: { ORCA_APP: appDir },
      repoRoot: join(dir, 'repo'),
      consentPath,
      showDialog: async opts => { seenMode = opts.mode; return 'declined' },
      applyPatch: async () => { applied += 1; return { ok: true, message: 'ok' } }
    })

    assert.equal(seenMode, 'reapply')
    assert.equal(applied, 0)
    assert.equal(res.decision, 'postponed')
    assert.equal(readConsent(consentPath), 'allowed')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('maybePromptOnActivate auto re-applies on Windows when already allowed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cost-hub-reapply-win-'))
  try {
    const rendererDir = join(dir, 'Programs', 'orca', 'resources', 'app.asar.unpacked', 'out', 'renderer')
    const repoRoot = join(dir, 'repo')
    const consentPath = join(dir, 'patch-consent.json')
    mkdirSync(rendererDir, { recursive: true })
    mkdirSync(repoRoot, { recursive: true })
    writeFileSync(join(repoRoot, 'setup.mjs'), '// stub\n')
    writeFileSync(join(rendererDir, 'index.html'), '<html><head></head></html>')
    saveConsent('allowed', consentPath, 'win32')

    let dialogShown = false
    let applied = 0
    const res = await maybePromptOnActivate({}, {
      platform: 'win32',
      env: { LOCALAPPDATA: dir },
      repoRoot,
      consentPath,
      showDialog: async () => { dialogShown = true; return 'allowed' },
      applyPatch: async () => { applied += 1; return { ok: true, message: 'reapplied' } }
    })

    assert.equal(dialogShown, false)
    assert.equal(applied, 1)
    assert.equal(res.autoReapplied, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Windows patch status detects a stale injected renderer bundle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-cost-hub-stale-renderer-'))
  try {
    const rendererDir = join(dir, 'Programs', 'orca', 'resources', 'app.asar.unpacked', 'out', 'renderer')
    const pluginDir = join(dir, 'plugin')
    const keyPath = join(dir, 'local.key')
    mkdirSync(rendererDir, { recursive: true })
    mkdirSync(pluginDir, { recursive: true })
    const key = 'b'.repeat(64)
    writeFileSync(keyPath, key)
    writeFileSync(join(pluginDir, 'setup.mjs'), '// setup\n')
    writeFileSync(join(pluginDir, 'renderer.js'), "const key = '__INSTALL_KEY__'\n")
    writeFileSync(join(rendererDir, 'index.html'), '<script defer src="../../../app.asar.unpacked/out/renderer/usage-suite.js"></script>')
    writeFileSync(join(rendererDir, 'usage-suite.js'), 'stale old renderer')

    const options = {
      platform: 'win32',
      env: { LOCALAPPDATA: dir },
      repoRoot: join(dir, 'repo'),
      pluginDir,
      keyPath,
      consentPath: join(dir, 'patch-consent.json')
    }
    const stale = detectPatchStatus(options)
    assert.equal(stale.installed, false)
    assert.equal(stale.available, true)
    assert.equal(stale.scriptPath, join(pluginDir, 'setup.mjs'))

    writeFileSync(join(rendererDir, 'usage-suite.js'), `const key = '${key}'\n`)
    const fresh = detectPatchStatus(options)
    assert.equal(fresh.installed, true)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('plugin bundle keeps the Windows patch installer and renderer in sync', () => {
  const root = join(import.meta.dirname, '..')
  assert.equal(readFileSync(join(root, 'setup.mjs'), 'utf8'), readFileSync(join(root, 'plugin', 'setup.mjs'), 'utf8'))
  assert.equal(readFileSync(join(root, 'renderer.js'), 'utf8'), readFileSync(join(root, 'plugin', 'renderer.js'), 'utf8'))
})
