import { describe } from 'vitest';
import { createDb } from './db';
import { defineParitySuite } from './parity';

describe('TS/SQL engine parity, 6 suits', () => {
  defineParitySuite(6, 3, () => createDb());
});
