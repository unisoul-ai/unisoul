/**
 * How a File's bytes may be served: which types a browser may show in place, and
 * which part of the bytes a `Range` header asks for. Hosted and local consumers
 * share these rules.
 */

/** Raster images only. SVG can run scripts, so it is never one of them. */
export const INLINE_IMAGE_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
] as const;

export const INLINE_VIDEO_TYPES = [
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/ogg',
] as const;

export const INLINE_AUDIO_TYPES = [
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/ogg',
  'audio/webm',
  'audio/aac',
  'audio/flac',
] as const;

/** The other types that are safe to show in place. */
export const INLINE_DOCUMENT_TYPES = ['application/pdf', 'text/plain'] as const;

/** Looks a type up as Files store it: lower case, without parameters. */
function matcher(types: readonly string[]): (mimeType: string) => boolean {
  const known = new Set(types);
  return (mimeType) => known.has(mimeType.split(';')[0]!.trim().toLowerCase());
}

export const isInlineImageType = matcher(INLINE_IMAGE_TYPES);
export const isInlineVideoType = matcher(INLINE_VIDEO_TYPES);
export const isInlineAudioType = matcher(INLINE_AUDIO_TYPES);
const isInlineDocumentType = matcher(INLINE_DOCUMENT_TYPES);

/** An image, video or audio type that is safe to show in place. */
export function isInlineMediaType(mimeType: string): boolean {
  return isInlineImageType(mimeType) || isInlineVideoType(mimeType) || isInlineAudioType(mimeType);
}

/**
 * True for types that may be sent with `Content-Disposition: inline`. Everything
 * else, SVG, HTML, XHTML and unknown types included, must be a download.
 */
export function isInlineFileType(mimeType: string): boolean {
  return isInlineMediaType(mimeType) || isInlineDocumentType(mimeType);
}

export type ByteRangeResult =
  /** Answer 206 with bytes `start` to `end`, both included. */
  | { type: 'ok'; start: number; end: number; length: number; contentRange: string }
  /** Answer 416 with this `Content-Range`. */
  | { type: 'unsatisfiable'; contentRange: string }
  /** No range, or one to ignore: answer 200 with all the bytes. */
  | { type: 'none' };

/**
 * Read a `Range` header with one byte range (RFC 9110, section 14). Malformed
 * headers, other units and lists of ranges are ignored, as the RFC allows.
 */
export function parseByteRange(
  header: string | null | undefined,
  totalSize: number,
): ByteRangeResult {
  if (!Number.isSafeInteger(totalSize) || totalSize < 0) {
    throw new RangeError('totalSize must be a whole number of 0 or more.');
  }
  const match = /^bytes=[ \t]*(\d*)-(\d*)[ \t]*$/i.exec(header?.trim() ?? '');
  if (!match) return { type: 'none' };
  const [, first, last] = match as unknown as [string, string, string];
  if (first === '' && last === '') return { type: 'none' };

  let start: number;
  let end = totalSize - 1;
  if (first === '') {
    // The last N bytes. More than there are means all of them; none is never satisfiable.
    const suffix = Number(last);
    start = suffix === 0 ? totalSize : Math.max(0, totalSize - suffix);
  } else {
    start = Number(first);
    if (last !== '') {
      if (Number(last) < start) return { type: 'none' };
      end = Math.min(end, Number(last));
    }
  }
  if (start >= totalSize) return { type: 'unsatisfiable', contentRange: `bytes */${totalSize}` };
  return {
    type: 'ok',
    start,
    end,
    length: end - start + 1,
    contentRange: `bytes ${start}-${end}/${totalSize}`,
  };
}
