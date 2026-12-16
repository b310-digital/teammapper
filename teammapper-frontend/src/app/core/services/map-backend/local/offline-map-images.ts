import {
  ImageReference,
  isImageDataUrl,
  isImageReference,
  toImageReference,
} from '@teammapper/shared';
import { v4 as uuidv4 } from 'uuid';
import { blobToDataUrl } from '../../mmp/node-images';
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

/** Backups embed referenced images so the file can be restored on another origin. */
export async function embedImages(
  file: OfflineMapFile,
  images: OfflineImages
): Promise<OfflineMapFile> {
  const urls = new Map<ImageReference, Promise<string>>();
  const nodes = await Promise.all(
    file.nodes.map(async node => {
      const src = node.image?.src;
      if (!node.image || !isImageReference(src)) return node;
      let url = urls.get(src);
      if (!url) {
        const image = images.get(src);
        if (!image) throw new Error('An image is missing from the saved map');
        url = blobToDataUrl(imageBlob(image));
        urls.set(src, url);
      }
      return { ...node, image: { ...node.image, src: await url } };
    })
  );
  return { ...file, nodes };
}

export function decodeImage(url: string): OfflineImage {
  const separator = url.indexOf(',');
  const type = url.slice('data:'.length, url.indexOf(';'));
  const bytes = Uint8Array.from(atob(url.slice(separator + 1)), char =>
    char.charCodeAt(0)
  );
  return { type, data: bytes.buffer };
}
