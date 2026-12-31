import assert from 'node:assert/strict';
import test from 'node:test';
import { apply as applyFullContext } from '../bridge/dsh-go-bridge/lib/companion/full-context.js';
import { companionFullRules, companionFullRulesWithoutMemory } from '../bridge/dsh-go-bridge/lib/companion/full-persona.js';

function sectionsFor(policy) {
  const sections = new Map();
  applyFullContext({
    get: name => name === 'dshGoCompanionPolicy' ? policy : name === 'dshGoCompanionContext' ? { profile: () => undefined } : undefined,
    systemPrompt: {
      getSectionOrder: name => name, getContextOrder: name => name,
      section: value => sections.set(value.name, value), context() {},
    },
  });
  return sections;
}

test('legacy companion memory rules keep the persona and only drop the legacy memory instruction', () => {
  assert.match(companionFullRules, /主动用 companion_remember/);
  assert.doesNotMatch(companionFullRulesWithoutMemory, /companion_remember/);
  assert.match(companionFullRulesWithoutMemory, /真实点按/);
  assert.match(companionFullRulesWithoutMemory, /开着「陪你看屏幕」时/);
  assert.doesNotMatch(companionFullRulesWithoutMemory, /companion_memory/);
});

test('a Plan B policy keeps the persona but removes legacy memory guidance from the full preset', () => {
  const sections = sectionsFor({ legacyMemory: false });
  const suffix = sections.get('deployment:persona-suffix').text;
  assert.doesNotMatch(suffix, /companion_remember/);
  assert.doesNotMatch(suffix, /companion_memory/);
  assert.match(suffix, /真实点按/);
  assert.match(sections.get('deployment:persona-prefix').text({ agent: {} }), /你是陈知遥，住在对方手机里的伙伴/);
});

test('the default policy keeps the legacy memory guidance', () => {
  const suffix = sectionsFor(undefined).get('deployment:persona-suffix').text;
  assert.match(suffix, /主动用 companion_remember/);
  assert.match(suffix, /companion_memory/);
});
