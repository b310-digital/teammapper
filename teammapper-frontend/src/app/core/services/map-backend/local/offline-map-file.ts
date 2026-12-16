import * as Y from 'yjs';
import { computeMapLayout } from '@teammapper/mmp';
import {
  acceptedArrows,
  arrowKey,
  DEFAULT_ROOT_COLOR_BACKGROUND,
  DEFAULT_ROOT_COLOR_NAME,
  DEFAULT_ROOT_FONT_SIZE,
  DEFAULT_ROOT_FONT_STYLE,
  DEFAULT_ROOT_FONT_WEIGHT,
  DEFAULT_ROOT_NAME,
  findMainRoot,
  MAP_FILE_VERSION,
  MapExport,
  MapNode,
  MapOptions,
  normalizeMapData,
  normalizeMapNode,
  parseMapFile,
  UserMapOptions,
  withMainRoot,
} from '@teammapper/shared';
import { v4 as uuidv4 } from 'uuid';
import {
  arrowEntries,
  arrowsMapOf,
  nodeEntries,
  nodesMapOf,
  populateYMapFromNodeProps,
  yMapToNodeProps,
} from '../../map-sync/yjs-utils';

export interface OfflineMapFile extends MapExport {
  options: MapOptions;
  metadata: { createdAt: string; lastModified: string };
}

export function readBackup(json: string, now: string): OfflineMapFile[] {
  const value: unknown = JSON.parse(json);
  if (
    typeof value !== 'object' ||
    value === null ||
    !('backupVersion' in value)
  ) {
    return [readOfflineMapFile(json, now)];
  }
  if (
    value.backupVersion !== 1 ||
    !('maps' in value) ||
    !Array.isArray(value.maps) ||
    !value.maps.length
  ) {
    throw new Error('Unsupported map backup');
  }
  return value.maps.map((map: unknown) =>
    readOfflineMapFile(JSON.stringify(map), now)
  );
}

export function readOfflineMapFile(json: string, now: string): OfflineMapFile {
  const file = parseMapFile(json);
  const fields: unknown = JSON.parse(json);
  const options = normalizeMapData(fields).options;
  const metadata =
    typeof fields === 'object' && fields !== null && 'metadata' in fields
      ? readMetadata(fields.metadata)
      : { createdAt: now, lastModified: now };
  const importedNodes = withMainRoot(file.nodes);
  const layout = importedNodes.some(node => !node.coordinates)
    ? computeMapLayout(importedNodes)
    : null;
  const nodes = importedNodes.map(node =>
    normalizeMapNode({
      ...node,
      isRoot: node.isRoot === true,
      coordinates: node.coordinates ?? layout?.get(node.id),
    })
  );
  if (
    nodes.filter(node => node.isRoot).length !== 1 ||
    findMainRoot(nodes)?.parent ||
    new Set(nodes.map(node => node.id)).size !== nodes.length
  ) {
    throw new Error('The map file needs one main root and unique node IDs');
  }

  return {
    version: MAP_FILE_VERSION,
    nodes,
    arrows: acceptedArrows(nodes, file.arrows),
    options,
    metadata,
  };
}

function readMetadata(value: unknown): OfflineMapFile['metadata'] {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('createdAt' in value) ||
    !('lastModified' in value) ||
    typeof value.createdAt !== 'string' ||
    typeof value.lastModified !== 'string' ||
    !Number.isFinite(Date.parse(value.createdAt)) ||
    !Number.isFinite(Date.parse(value.lastModified))
  ) {
    throw new Error('The map file has invalid dates');
  }
  return {
    createdAt: new Date(value.createdAt).toISOString(),
    lastModified: new Date(value.lastModified).toISOString(),
  };
}

/**
 * The root node of a new map, with the defaults the backend fills in for a
 * value the settings leave empty.
 */
export function newRootNode(settings: UserMapOptions['rootNode']): MapNode {
  return {
    id: uuidv4(),
    parent: null,
    k: 1,
    isRoot: true,
    protected: false,
    name: settings.name || DEFAULT_ROOT_NAME,
    coordinates: { x: 0, y: 0 },
    colors: {
      name: settings.colors.name || DEFAULT_ROOT_COLOR_NAME,
      background: settings.colors.background || DEFAULT_ROOT_COLOR_BACKGROUND,
      branch: settings.colors.branch ?? '',
    },
    font: {
      size: settings.font.size || DEFAULT_ROOT_FONT_SIZE,
      style: settings.font.style || DEFAULT_ROOT_FONT_STYLE,
      weight: settings.font.weight || DEFAULT_ROOT_FONT_WEIGHT,
    },
    image: { src: settings.image?.src ?? '', size: settings.image?.size ?? 0 },
    link: { href: '' },
  };
}

/**
 * Loads the saved map in one transaction. A waiting tab calls it again
 * under the edit lock before it starts saving.
 */
export function loadMapFile(doc: Y.Doc, file: OfflineMapFile): void {
  const nodes = nodesMapOf(doc);
  const arrows = arrowsMapOf(doc);
  const options = doc.getMap('mapOptions');
  doc.transact(() => {
    nodes.clear();
    arrows.clear();
    options.clear();
    for (const node of file.nodes) {
      const entry = new Y.Map<unknown>();
      populateYMapFromNodeProps(entry, node);
      nodes.set(node.id, entry);
    }
    for (const { source, target } of file.arrows) {
      const entry = new Y.Map<unknown>();
      entry.set('source', source);
      entry.set('target', target);
      arrows.set(arrowKey(source, target), entry);
    }
    for (const [key, value] of Object.entries(file.options)) {
      options.set(key, value);
    }
  });
}

export function mapFileFromDoc(doc: Y.Doc): Omit<OfflineMapFile, 'metadata'> {
  const nodes = nodeEntries(nodesMapOf(doc)).map(([id, node]) =>
    normalizeMapNode({ ...yMapToNodeProps(node), id })
  );
  const arrows = arrowEntries(arrowsMapOf(doc)).map(([, arrow]) => arrow);
  return {
    version: MAP_FILE_VERSION,
    nodes,
    arrows,
    options: normalizeMapData({ options: doc.getMap('mapOptions').toJSON() })
      .options,
  };
}
