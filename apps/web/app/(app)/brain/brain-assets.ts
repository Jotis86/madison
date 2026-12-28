import { assetType, isAssetPath, MAX_ASSET_BYTES } from '@madison/core/madison/brain/asset-files';
import { matchesSearch, MISSING, type BrainMap, type MapNode } from './brain-graph';

/** Where a file's bytes are; `image` when the page can draw them. */
export interface AssetFile {
  url: string;
  image: boolean;
}

/** Gives the file behind a node, or null when there is none to show or download. */
export type AssetFileOf = (node: MapNode) => AssetFile | null;

const isAsset = (node: MapNode) => isAssetPath(node.id) && node.kind !== MISSING;

/** Why madison-agentd does not send this asset, in a sentence; null when it does. */
export function notServed(node: MapNode): string | null {
  if (!isAsset(node)) return null;
  if (!assetType(node.id)) return 'Files of this type do not open here.';
  return node.bytes > MAX_ASSET_BYTES ? 'Files over 10 MB do not open here.' : null;
}

export const liveAssetFile: AssetFileOf = (node) => {
  const type = assetType(node.id);
  if (!isAsset(node) || !type || notServed(node)) return null;
  return { url: `/api/brain/asset?path=${encodeURIComponent(node.id)}`, image: type.image };
};

/** The demo's images are public files of this app; its other files are names only. */
export const demoAssetFile: AssetFileOf = (node) =>
  isAsset(node) && assetType(node.id)?.image ? { url: `/demo-brain/${node.id}`, image: true } : null;

/** The assets that match the search, by the folder they are in, folders and titles in order. */
export function assetFolders({ map, term }: { map: BrainMap; term: string }): Array<{ folder: string; nodes: MapNode[] }> {
  const folders = new Map<string, MapNode[]>();
  for (const node of map.nodes) {
    if (!isAsset(node) || !matchesSearch({ node, term })) continue;
    const folder = node.id.slice(0, node.id.lastIndexOf('/'));
    folders.set(folder, [...(folders.get(folder) ?? []), node]);
  }
  return [...folders]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, nodes]) => ({ folder, nodes: nodes.sort((a, b) => a.title.localeCompare(b.title)) }));
}

/** Starts the browser's download of a file of this app. */
export function download({ url, name }: { url: string; name: string }): void {
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
}
