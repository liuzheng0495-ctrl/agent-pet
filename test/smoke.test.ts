import AdmZip from 'adm-zip';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LocalEventServer } from '../src/main/event-server';
import { HookInstaller, resolveDefaultInstallerPaths } from '../src/main/hook-installer';
import { LogWatcher } from '../src/main/log-watcher';
import { PetManager, probeImageDimensions } from '../src/main/pet-manager';
import { TaskTracker } from '../src/main/task-tracker';
import { computeV2GazeCell, deriveAggregatePetState } from '../src/shared/pet-spec';

async function runTests() {
  const rootDir = path.resolve(__dirname, '..');
  const builtinPetsDir = path.join(rootDir, 'resources', 'builtin-pets');
  const binDir = path.join(rootDir, 'resources', 'bin');

  console.log('1. Verifying built-in Mo Zhu V2 atlas & Windows native binaries...');
  assert.ok(fs.existsSync(path.join(binDir, 'pet-hook.exe')), 'pet-hook.exe must exist');
  assert.ok(fs.existsSync(path.join(binDir, 'pet-win32.exe')), 'pet-win32.exe must exist');

  const mozhuSprite = path.join(builtinPetsDir, 'mozhu', 'spritesheet.webp');
  const dims = probeImageDimensions(mozhuSprite);
  assert.deepEqual(dims, { width: 1536, height: 2288 }, 'Mo Zhu atlas should be canonical 1536x2288 V2');

  console.log('2. Verifying V2 16-direction gaze math...');
  assert.equal(computeV2GazeCell(5, -5, false), null, 'Deadzone should return null');
  assert.deepEqual(computeV2GazeCell(0, -120, false), { row: 9, col: 0 }, 'North -> row 9 col 0');
  assert.deepEqual(computeV2GazeCell(120, 0, false), { row: 9, col: 4 }, 'East -> row 9 col 4');
  assert.deepEqual(computeV2GazeCell(0, 120, false), { row: 10, col: 0 }, 'South -> row 10 col 0');
  assert.deepEqual(computeV2GazeCell(-120, 0, false), { row: 10, col: 4 }, 'West -> row 10 col 4');
  assert.deepEqual(computeV2GazeCell(120, 0, true), { row: 10, col: 4 }, 'Flipped East mirrors to col 4 row 10');

  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'mozhu-test-'));
  try {
    console.log('3. Verifying PetManager built-in discovery & .petpack import...');
    const userPetsDir = path.join(tmpHome, 'user-pets');
    const codexPetsDir = path.join(tmpHome, '.codex', 'pets');
    const pm = new PetManager(builtinPetsDir, userPetsDir, codexPetsDir);

    const initialPets = pm.listPets();
    assert.equal(initialPets.length, 1);
    assert.equal(initialPets[0].id, 'mozhu');
    assert.equal(initialPets[0].displayName, '墨竹');
    assert.equal(initialPets[0].version, 2);

    // Create a mock .petpack zip and import it
    const zip = new AdmZip();
    zip.addFile(
      'pet.json',
      Buffer.from(
        JSON.stringify({
          id: 'bamboo-friend',
          displayName: '竹友',
          spritesheetPath: 'spritesheet.webp',
          spriteVersionNumber: 2,
        }),
      ),
    );
    zip.addLocalFile(mozhuSprite, '', 'spritesheet.webp');
    const packPath = path.join(tmpHome, 'bamboo-friend.petpack');
    zip.writeZip(packPath);

    const imported = pm.importPetFromPath(packPath);
    assert.equal(imported.id, 'bamboo-friend');
    assert.equal(imported.displayName, '竹友');
    assert.equal(pm.listPets().length, 2);
    assert.ok(pm.removeImportedPet('bamboo-friend'));
    assert.equal(pm.listPets().length, 1);

    console.log('4. Verifying HookInstaller non-destructive merge & uninstall...');
    const agHooksFile = path.join(tmpHome, '.gemini', 'config', 'hooks.json');
    const cxHooksFile = path.join(tmpHome, '.codex', 'hooks.json');
    fs.mkdirSync(path.dirname(agHooksFile), { recursive: true });
    fs.mkdirSync(path.dirname(cxHooksFile), { recursive: true });

    // Seed existing user hooks to verify they are preserved
    fs.writeFileSync(
      agHooksFile,
      JSON.stringify({ 'my-existing-linter': { Stop: [{ command: 'echo ok' }] } }),
    );
    fs.writeFileSync(
      cxHooksFile,
      JSON.stringify({
        hooks: {
          PreToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: 'node guard.js' }] }],
        },
      }),
    );

    const installer = new HookInstaller(resolveDefaultInstallerPaths(binDir, tmpHome));
    const installedStatus = installer.installAll(47821);
    assert.equal(installedStatus.antigravityInstalled, true);
    assert.equal(installedStatus.codexInstalled, true);
    assert.ok(fs.existsSync(installedStatus.hookBinaryPath), 'Stable pet-hook.exe should be copied');

    // Re-install idempotency check
    installer.installAll(47821);
    const cxParsed = JSON.parse(fs.readFileSync(cxHooksFile, 'utf-8'));
    assert.equal(cxParsed.hooks.PreToolUse.length, 2, 'Should keep existing hook + 1 MoZhu hook without duplicating');

    const uninstalledStatus = installer.uninstallAll(47821);
    assert.equal(uninstalledStatus.antigravityInstalled, false);
    assert.equal(uninstalledStatus.codexInstalled, false);
    const agAfter = JSON.parse(fs.readFileSync(agHooksFile, 'utf-8'));
    assert.ok(agAfter['my-existing-linter'], 'User Antigravity hook must survive uninstall');
    const cxAfter = JSON.parse(fs.readFileSync(cxHooksFile, 'utf-8'));
    assert.equal(cxAfter.hooks.PreToolUse.length, 1, 'User Codex hook must survive uninstall');

    console.log('5. Verifying TaskTracker + LocalEventServer end-to-end lifecycle...');
    const tracker = new TaskTracker();
    const server = new LocalEventServer(tracker);
    const port = await server.start(47890);

    const postHook = async (body: unknown) => {
      const resp = await fetch(`http://127.0.0.1:${port}/api/hook-event`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      assert.equal(resp.status, 200);
    };

    await postHook({
      source: 'antigravity',
      hookEvent: 'PreToolUse',
      hostHwnd: 123456,
      payload: {
        conversationId: 'conv-1',
        cwd: 'C:\\Work\\app-frontend',
        lastUserInput: '<USER_REQUEST>\n实现用户登录界面\n</USER_REQUEST>',
        toolCall: { name: 'write_file', args: { toolAction: '编写 Login.tsx' } },
      },
    });

    let tasks = tracker.getTasks();
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].title, '实现用户登录界面');
    assert.equal(tasks[0].status, 'running');
    assert.equal(deriveAggregatePetState(tasks).anim, 'running');

    await postHook({
      source: 'codex',
      hookEvent: 'PermissionRequest',
      payload: {
        session_id: 'cx-99',
        cwd: 'C:\\Work\\api-server',
        prompt: '执行数据库迁移',
        tool_name: 'Bash',
      },
    });

    tasks = tracker.getTasks();
    assert.equal(tasks.length, 2);
    assert.equal(tasks[0].source, 'codex', 'needs_input task sorts above running task');
    assert.equal(tasks[0].status, 'needs_input');
    assert.equal(deriveAggregatePetState(tasks).anim, 'review');

    await postHook({
      source: 'codex',
      hookEvent: 'Stop',
      payload: { session_id: 'cx-99' },
    });
    await postHook({
      source: 'antigravity',
      hookEvent: 'Stop',
      payload: { conversationId: 'conv-1', fullyIdle: true },
    });

    tasks = tracker.getTasks();
    assert.ok(tasks.every((t) => t.status === 'completed'));
    assert.equal(deriveAggregatePetState(tasks).anim, 'waving');

    console.log('6. Verifying LogWatcher fallback ingestion...');
    const sessionDir = path.join(tmpHome, '.codex', 'sessions', '2026', '12', '31');
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionDir, 'rollout-fallback.jsonl'),
      [
        JSON.stringify({ type: 'session_meta', payload: { id: 'fallback-cx', cwd: 'C:\\Demo' } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'user_message', message: '检查内存泄漏问题' } }),
        JSON.stringify({ type: 'event_msg', payload: { type: 'exec_approval_request' } }),
      ].join('\n') + '\n',
    );

    const watcher = new LogWatcher(tracker, tmpHome);
    watcher.scanOnce();
    const fallbackTask = tracker.getTasks().find((t) => t.conversationId === 'fallback-cx');
    assert.ok(fallbackTask, 'LogWatcher should discover fallback Codex session');
    assert.equal(fallbackTask.title, '检查内存泄漏问题');
    assert.equal(fallbackTask.status, 'needs_input');

    server.stop();
    tracker.dispose();
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }

  console.log('All automated smoke tests passed! ✓');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
