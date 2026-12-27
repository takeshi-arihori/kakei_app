import { describe, expect, it } from 'vitest';
import { invitationReferenceNumber } from './invitation-reference-number';

describe('招待の照合番号（#246 §6）', () => {
  it('invitationIdの先頭8文字を大文字にし、4文字ずつ区切る', () => {
    expect(
      invitationReferenceNumber('ab12cd34-5e6f-4a7b-8c9d-0e1f2a3b4c5d'),
    ).toBe('AB12-CD34');
  });
});
