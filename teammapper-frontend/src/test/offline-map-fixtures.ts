import * as Y from 'yjs';

// Frozen examples of the original storage layout. Build them without the
// current serializer so a later change to it cannot silently update the input.
export function originalMap(stamped: boolean): Uint8Array {
  const doc = new Y.Doc();
  const nodes = doc.getMap('nodes');
  nodes.set(
    'root',
    new Y.Map<unknown>([
      ['name', 'Garden'],
      ['parent', null],
      ['isRoot', true],
      ['colors', new Y.Map([['background', '#224422']])],
    ])
  );
  nodes.set(
    'a',
    new Y.Map<unknown>([
      ['name', 'Apples'],
      ['parent', 'root'],
    ])
  );
  nodes.set(
    'b',
    new Y.Map<unknown>([
      ['name', 'Pears'],
      ['parent', 'root'],
    ])
  );
  doc.getMap('arrows').set(
    'a:b',
    new Y.Map([
      ['source', 'a'],
      ['target', 'b'],
    ])
  );
  doc.getMap('mapOptions').set('fontMaxSize', 42);
  if (stamped) doc.getMap('meta').set('formatNumber', 1);
  const bytes = Y.encodeStateAsUpdate(doc);
  doc.destroy();
  return bytes;
}
