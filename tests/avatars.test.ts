import assert from 'node:assert/strict';
import { test } from 'node:test';
import { setupEnv } from './helpers.ts';

setupEnv();
const { cleanDrawing } = await import('../src/avatars.ts');

test('a drawing keeps its shapes, gradients and clips', () => {
  const body = '<defs><linearGradient id="a"><stop offset="0" stop-color="#fff"/></linearGradient><clipPath id="b"><rect width="9" height="9"/></clipPath></defs><g clip-path="url(#b)"><path d="M0 0h9" fill="url(#a)"/></g>';
  assert.ok(cleanDrawing(body)?.includes(body));
  assert.equal(cleanDrawing(`<!-- a cat --><svg width="5" onload="x()">${body}</svg>`), cleanDrawing(body), 'the outer frame is ours');
});

test('anything but shapes and colours is refused', () => {
  for (const bad of [
    '',
    'no drawing at all',
    '<script>alert(1)</script>',
    '<path d="M0 0"/><foreignObject><p>x</p></foreignObject>',
    '<image href="https://example.com/x.png"/>',
    '<style>*{fill:red}</style><path d="M0 0"/>',
    '<path d="M0 0" onclick="x()"/>',
    '<path d="M0 0" style="fill:red"/>',
    '<path d="M0 0" fill="url(https://example.com/#a)"/>',
    '<path d="M0 0" fill="url( \'data:x\')"/>',
    '<!DOCTYPE svg [<!ENTITY x "y">]><path d="M0 0"/>',
    '<path d="M0 0" id="&x;"/>',
    `<path d="${'M0 0'.repeat(20_000)}"/>`,
  ])
    assert.equal(cleanDrawing(bad), null, bad.slice(0, 60));
});
