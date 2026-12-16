import {
  ImageReference,
  isImageDataUrl,
  isImageReference,
  toImageReference,
} from '@teammapper/shared';
import { v4 as uuidv4 } from 'uuid';
import { OfflineMapFile } from './offline-map-file';

export interface OfflineImage {
  // ArrayBuffers also work in WebKit private windows where storing a Blob can fail.
  data: ArrayBuffer;
  type: string;
}

export type OfflineImages = Map<ImageReference, OfflineImage>;

export function imageBlob(image: OfflineImage): Blob {
  return new Blob([image.data], { type: image.type });
}

/** Keeps imported image data in the map only until it is saved. */
export function separateImages(
  file: OfflineMapFile,
  available: OfflineImages = new Map(),
  imported = new Map<string, ImageReference>()
): { file: OfflineMapFile; images: OfflineImages } {
  const images: OfflineImages = new Map();
  const nodes = file.nodes.map(node => {
    const src = node.image?.src;
    if (!node.image || (!isImageDataUrl(src) && !isImageReference(src))) {
      return node;
    }

    let reference = isImageReference(src) ? src : imported.get(src);
    if (!reference && isImageDataUrl(src)) {
      reference = toImageReference(uuidv4());
      available.set(reference, decodeImage(src));
      imported.set(src, reference);
    }

    const image = reference && available.get(reference);
    if (reference && image) images.set(reference, image);
    return {
      ...node,
      image: { ...node.image, src: image && reference ? reference : '' },
    };
  });
  return { file: { ...file, nodes }, images };
}

export function decodeImage(url: string): OfflineImage {
  const separator = url.indexOf(',');
  const type = url.slice('data:'.length, url.indexOf(';'));
  const bytes = Uint8Array.from(atob(url.slice(separator + 1)), char =>
    char.charCodeAt(0)
  );
  return { type, data: bytes.buffer };
}
