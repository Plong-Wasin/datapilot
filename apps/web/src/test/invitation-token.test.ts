import './dom';
import { expect, test } from 'bun:test';
import { forgetInvitationToken, readInvitationToken } from '../lib/invitation-token';

test('the token leaves the address bar once read and survives a reload', () => {
  window.history.replaceState(null, '', '/invitations/accept#token=abc123');
  expect(readInvitationToken()).toBe('abc123');
  expect(window.location.href).toBe('http://app.test/invitations/accept');
  expect(readInvitationToken()).toBe('abc123');
  forgetInvitationToken();
  expect(readInvitationToken()).toBeNull();
});
