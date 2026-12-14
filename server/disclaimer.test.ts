import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MODES } from '../shared/modes';
import { DEMO_SLUG } from '../shared/tenant';
import { TRADE_SLUGS } from '../shared/tradeSite';
import { disclaimerForCaller } from './tenants';

const HVAC_MARK = /refrigerant|gas utility|gas-line repairs/i;

test('each trade keeps its own safety disclaimer', () => {
  assert.equal(
    MODES.hvac.safety,
    'Visual dispatch and triage only. This call never gives a binding price, and it will not walk you through electrical, refrigerant, or gas-line repairs. If you smell gas, leave the area and call your gas utility.',
  );
  assert.equal(
    MODES.plumbing.safety,
    'Visual estimate only. This call will not walk you through opening pressurized pipes or gas water heater repairs. If there is active flooding, shut off the main water valve.',
  );
  assert.equal(
    MODES.roofing.safety,
    'Visual estimate only. Stay safely on the ground or indoors. Never climb onto the roof or a ladder for this call.',
  );
  assert.equal(
    MODES.electrical.safety,
    'Visual estimate only. Never open a live breaker panel cover or touch exposed wiring. If you smell burning or see sparks, shut off power if it is safe and call emergency services.',
  );
  assert.equal(
    MODES['appliance-repair'].safety,
    'Visual estimate only. This call will not walk you through live electrical, gas-line, or high-voltage repairs. Unplug the appliance or leave the panels closed during the call.',
  );
  assert.equal(
    MODES['auto-body'].safety,
    'Visual estimate only. Stay parked in a safe, well-lit spot. Final pricing may adjust after an in-shop teardown for hidden structural damage.',
  );

  const seen = new Set<string>();
  for (const slug of TRADE_SLUGS) {
    const line = MODES[slug].safety;
    assert.equal(seen.has(line), false, slug);
    seen.add(line);
    if (slug !== 'hvac') assert.doesNotMatch(line, HVAC_MARK, slug);
  }
});

test('the shared demo tenant answers with the calling trade site disclaimer', () => {
  const stored = MODES.hvac.safety;
  assert.equal(disclaimerForCaller(DEMO_SLUG, stored, undefined), stored);
  assert.equal(disclaimerForCaller(DEMO_SLUG, stored, 'https://visual-intake-demo.onrender.com'), stored);
  assert.equal(disclaimerForCaller('other-shop', 'Custom shop line.', 'https://jet-plumbing.onrender.com'), 'Custom shop line.');
  for (const slug of TRADE_SLUGS) {
    const line = disclaimerForCaller(DEMO_SLUG, stored, `https://jet-${slug}.onrender.com`);
    if (slug === 'electrical') {
      assert.equal(line, stored, slug);
      continue;
    }
    assert.equal(line, MODES[slug].safety, slug);
  }
});
