import 'fake-indexeddb/auto';
import { deserialize, serialize } from 'node:v8';

// fake-indexeddb copies stored values with structuredClone, which jsdom lacks.
globalThis.structuredClone ??= <T>(value: T): T =>
  deserialize(serialize(value));
