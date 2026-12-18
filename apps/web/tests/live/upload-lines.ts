// What the live proofs read out of signed file URLs and the uploader's request log. Pure, so it is tested without a store.
//
// A file's storage key is episodes/<episode>/<sha256>/<name>. The two stores put it in different places of a URL:
//   fs store, PUT and GET:  <app>/api/v1/blobs/episodes/<episode>/<sha256>/<name>?op=...&sig=...
//   Vercel Blob, GET:       https://<store>.private.blob.vercel-storage.com/episodes/<episode>/<sha256>/<name>?vercel-blob-...
//   Vercel Blob, PUT:       https://vercel.com/api/blob/?pathname=episodes%2F<episode>%2F<sha256>%2F<name>&vercel-blob-...

const KEY = /(?:^|\/)episodes\/(.+)$/;

/** The file a signed URL names, as <episode>/<sha256>/<name>, or null when the URL names no episode file. */
export function fileOf(url: string): string | null {
  try {
    const parsed = new URL(url, 'http://relative.invalid');
    return KEY.exec(parsed.searchParams.get('pathname') ?? decodeURIComponent(parsed.pathname))?.[1] ?? null;
  } catch {
    return null;
  }
}

/** A URL with the values of its query cut out, safe to print: signatures live in the values. */
const shapeOf = (text: string) => text.replace(/=[^&\s"]*/g, '=…');

/** Like `fileOf`, for a URL that has to name a file. */
export function mustFileOf(url: string, what: string): string {
  const file = fileOf(url);
  if (file === null) throw new Error(`Cannot tell which file ${what} is for. Expected episodes/<episode>/<sha256>/<name> in the path or in the pathname parameter, got: ${shapeOf(url)}`);
  return file;
}

const PUT = /HTTP Request: PUT (\S+) "HTTP\/[\d.]+ 2\d\d\b/;

/** The files of the PUTs the uploader logged as answered with success, in order. The uploader takes any 2xx as stored. */
export function loggedPuts(lines: string[]): string[] {
  return lines.flatMap((line) => {
    const put = PUT.exec(line);
    return put ? [mustFileOf(put[1], 'this logged PUT')] : [];
  });
}

/** Cuts the credentials of a signed URL out of text that goes to a transcript: the fs store's sig, and Vercel Blob's delegation and signature. */
export const redactSigned = (text: string) => text.replace(/\b(sig|vercel-blob-delegation|vercel-blob-signature)=[^&\s"]+/g, '$1=…');
