/**
 * Angular registers the worker before prefetch finishes. Read its scoped
 * manifest offline and check one complete app cache, never a sum of versions.
 * Keep these Angular cache names covered by the production browser test.
 */
export async function isAppCached(scope: string): Promise<boolean> {
  const prefix = 'ngsw:' + new URL(scope).pathname + ':';
  const options = { cacheName: prefix + 'db:control' };
  const latest = await caches.match('/latest', options);
  const manifests = await caches.match('/manifests', options);
  if (!latest || !manifests) return false;
  const hash: string = (await latest.json()).latest;
  const groups: { name: string; urls: string[] }[] =
    (await manifests.json())[hash]?.assetGroups ?? [];
  const files = groups.find(group => group.name === 'app')?.urls;
  if (!files?.length) return false;
  const name = prefix + hash + ':assets:app:cache';
  if (!(await caches.has(name))) return false;
  const cached = new Set(
    (await (await caches.open(name)).keys()).map(key => key.url)
  );
  return files.every(file => cached.has(new URL(file, scope).href));
}
