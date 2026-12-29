import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupEnv } from './helpers.ts';

setupEnv();
const { cleanPath, launchAgentPlist } = await import('../scripts/mac/autostart.ts');

test('the launchd agent keeps the terminal PATH without npm entries', () => {
  const path = cleanPath('/x/node_modules/.bin:/lib/node_modules/npm/node-gyp-bin:/opt/homebrew/bin:/usr/bin:/opt/homebrew/bin', ':');
  assert.equal(path, '/opt/homebrew/bin:/usr/bin');
});

test('the launchd agent runs start.sh, restarts after a crash only, and escapes paths', () => {
  const plist = launchAgentPlist('/Users/a&b/My Castores', '/usr/bin');
  assert.match(plist, /<string>\/Users\/a&amp;b\/My Castores\/scripts\/mac\/start\.sh<\/string>/);
  assert.match(plist, /<key>SuccessfulExit<\/key><false\/>/);
  assert.doesNotMatch(plist, /a&b/);
});
