import { describe } from 'vitest';
import { createDb } from './db';
import { defineParitySuite } from './parity';

describe('TS/SQL engine parity, 4 suits', () => {
  defineParitySuite(4, 3, () => createDb());
});
