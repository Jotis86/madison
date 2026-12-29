import { mediaAddress } from './media-address';

const HOSTS = new Set(['drive.google.com', 'drive.usercontent.google.com']);
const ID = /^[A-Za-z0-9_-]{10,128}$/;
const KEY = /^[A-Za-z0-9_-]{1,128}$/;
const IN_PATH = /^\/(?:u\/\d+\/)?file\/(?:u\/\d+\/)?d\/([^/]+)(?:\/(?:view|preview|edit)?)?$/;
const IN_QUERY = /^\/(?:u\/\d+\/)?(?:uc|open|download)$/;

/** The addresses of one file of Google Drive, each made here from the id of the file. */
export interface DriveFile {
  /** Google's own player, for a frame. */
  player: string;
  /** A small picture of the file: of a video, its first picture. */
  picture: string;
  /** The page of the file. */
  page: string;
}

/**
 * The file of Google Drive that a link names, or null. Google does not give a file of Drive to a player of another site, so it plays only in
 * Google's own player. Only the id goes from the link into the addresses, and the key that Google wants for some files that were shared
 * before September 2021. A link that names two of one, or has them in a place that we do not know, is no link of Drive for us.
 */
export function driveFileOf(link: string): DriveFile | null {
  const address = mediaAddress(link);
  if (!address) return null;
  const url = new URL(address);
  if (!HOSTS.has(url.hostname) || url.port) return null;
  const inPath = IN_PATH.exec(url.pathname)?.[1];
  const inQuery = url.searchParams.getAll('id');
  const ids = inPath !== undefined ? [inPath, ...inQuery] : IN_QUERY.test(url.pathname) ? inQuery : [];
  const keys = url.searchParams.getAll('resourcekey');
  const [id, key] = [ids[0], keys[0]];
  if (id === undefined || ids.length > 1 || !ID.test(id)) return null;
  if (keys.length > 1 || (key !== undefined && !KEY.test(key))) return null;
  const file = `https://drive.google.com/file/d/${id}`;
  return {
    player: `${file}/preview${key ? `?resourcekey=${key}` : ''}`,
    picture: `https://drive.google.com/thumbnail?id=${id}&sz=w600${key ? `&resourcekey=${key}` : ''}`,
    page: `${file}/view${key ? `?resourcekey=${key}` : ''}`,
  };
}
