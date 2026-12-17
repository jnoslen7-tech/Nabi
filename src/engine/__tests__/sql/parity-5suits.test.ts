import { describe } from 'vitest';
import { createDb } from './db';
import { defineParitySuite } from './parity';

describe('TS/SQL engine parity, 5 suits', () => {
  defineParitySuite(5, 3, () => createDb());
});
