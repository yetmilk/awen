// 工人系统提示里的 Unity 规矩只给 Unity 项目（审计 F4）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isUnityProject, unityNote, UNITY_NOTE } from './unityguard';

const mk = (files: string[]) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'unitynote-'));
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    fs.writeFileSync(path.join(d, f), 'm_EditorVersion: 2022.3.0f1\n');
  }
  return d;
};

test('Unity 工程在根目录：带 Unity 规矩', () => {
  const d = mk(['ProjectSettings/ProjectVersion.txt', 'Assets/a.cs']);
  assert.equal(isUnityProject(d), true);
  assert.equal(unityNote(d), UNITY_NOTE);
});

test('Unity 工程在下一层子目录（Client/）：也算', () => {
  assert.equal(isUnityProject(mk(['Client/ProjectSettings/ProjectVersion.txt', 'server/main.go'])), true);
});

test('网页 / 后端项目：不带 Unity 规矩', () => {
  const d = mk(['package.json', 'src/index.ts']);
  assert.equal(isUnityProject(d), false);
  assert.equal(unityNote(d), '');
});

test('目录不存在不报错', () => {
  assert.equal(isUnityProject(path.join(os.tmpdir(), 'no-such-dir-unitynote')), false);
});
