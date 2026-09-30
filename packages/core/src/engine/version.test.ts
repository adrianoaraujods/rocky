import { describe, expect, it } from 'vitest';
import { INDEX_FORMAT_VERSION } from './version';

describe('INDEX_FORMAT_VERSION', () => {
  it('is 1 for the ADR-0004 versioned index format', () => {
    expect(INDEX_FORMAT_VERSION).toBe(1);
  });
});