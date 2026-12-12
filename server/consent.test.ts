import assert from 'node:assert/strict';
import { test } from 'node:test';
import { greetingInstructions } from '../shared/prompts';
import {
  RECORDING_NO_DETAIL,
  RECORDING_NO_LABEL,
  RECORDING_NOTE,
  RECORDING_QUESTION,
  RECORDING_YES_DETAIL,
  RECORDING_YES_LABEL,
  recordingDecision,
} from '../shared/recordingConsent';

test('recording consent is one required Yes or No, with no silent default', () => {
  assert.equal(RECORDING_QUESTION, 'Can we record and save this video call to prepare your estimate?');
  assert.equal(RECORDING_NOTE, 'Saving the video helps the shop prepare an accurate estimate.');
  assert.equal(RECORDING_YES_LABEL, 'Yes, record & save video');
  assert.match(RECORDING_YES_DETAIL, /Saves the video/);
  assert.equal(RECORDING_NO_LABEL, "No, don't save video");
  assert.equal(RECORDING_NO_DETAIL, 'The call continues without saving the recording.');

  assert.equal(recordingDecision(null, 1_700_000_000_000), null);
  assert.equal(recordingDecision(undefined, 1_700_000_000_000), null);
});

test('Yes records consentAt, saves the video, and keeps the recorded greeting', () => {
  const yes = recordingDecision('yes', 1_700_000_000_100);
  assert.deepEqual(yes, { consentAt: 1_700_000_000_100, recordingOptOut: false });
  assert.match(greetingInstructions('hvac', 'Northline', yes!.recordingOptOut), /recorded to prepare their estimate/);
  assert.match(greetingInstructions('auto-body', 'Shine Works', false), /recorded to prepare their estimate/);
});

test('No skips the saved recording and keeps the non-recorded greeting', () => {
  const no = recordingDecision('no', 1_700_000_000_100);
  assert.deepEqual(no, { consentAt: null, recordingOptOut: true });
  assert.match(greetingInstructions('hvac', 'Northline', no!.recordingOptOut), /not to save a recording/);
  assert.match(greetingInstructions('auto-body', 'Shine Works', true), /photos they take/);
  assert.doesNotMatch(greetingInstructions('hvac', 'Northline', true), /this call is recorded to prepare their estimate/);
});
