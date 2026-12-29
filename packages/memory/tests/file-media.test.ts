import { describe, expect, it } from 'vitest';
import {
  INLINE_AUDIO_TYPES,
  INLINE_IMAGE_TYPES,
  INLINE_VIDEO_TYPES,
  isInlineAudioType,
  isInlineFileType,
  isInlineImageType,
  isInlineMediaType,
  isInlineVideoType,
  parseByteRange,
} from '../src/index.js';

describe('inline types', () => {
  it('puts each media type in one family', () => {
    const families = [
      [INLINE_IMAGE_TYPES, isInlineImageType],
      [INLINE_VIDEO_TYPES, isInlineVideoType],
      [INLINE_AUDIO_TYPES, isInlineAudioType],
    ] as const;
    for (const [types, own] of families) {
      for (const type of types) {
        expect(own(type), type).toBe(true);
        expect(families.filter(([, is]) => is(type))).toHaveLength(1);
        expect(isInlineMediaType(type) && isInlineFileType(type), type).toBe(true);
      }
    }
  });

  it('shows PDF and plain text in place, which are not media', () => {
    for (const type of ['application/pdf', 'text/plain', 'Text/Plain; charset=utf-8']) {
      expect(isInlineFileType(type), type).toBe(true);
      expect(isInlineMediaType(type), type).toBe(false);
    }
  });

  it('keeps types that can run scripts, and unknown ones, as downloads', () => {
    for (const type of [
      'image/svg+xml',
      'IMAGE/SVG+XML; charset=utf-8',
      'text/html',
      'application/xhtml+xml',
      'application/xml',
      'text/markdown',
      'application/octet-stream',
      'image/tiff',
      'image/*',
      'video/x-matroska',
      'constructor',
      '',
    ]) {
      expect(isInlineFileType(type), type).toBe(false);
      expect(isInlineMediaType(type), type).toBe(false);
    }
  });
});

describe('parseByteRange', () => {
  const ok = (start: number, end: number, total = 100) => ({
    type: 'ok',
    start,
    end,
    length: end - start + 1,
    contentRange: `bytes ${start}-${end}/${total}`,
  });

  it.each([
    ['bytes=0-0', ok(0, 0)],
    ['bytes=10-19', ok(10, 19)],
    ['bytes=10-', ok(10, 99)],
    ['bytes=0-', ok(0, 99)],
    ['bytes=99-', ok(99, 99)],
    ['bytes=90-1000', ok(90, 99)],
    ['bytes=-1', ok(99, 99)],
    ['bytes=-100', ok(0, 99)],
    ['bytes=-1000', ok(0, 99)],
    [' Bytes=1-2 ', ok(1, 2)],
    [`bytes=5-${'9'.repeat(400)}`, ok(5, 99)],
  ])('reads %s', (header, expected) => {
    expect(parseByteRange(header, 100)).toEqual(expected);
  });

  it.each(['bytes=100-', 'bytes=100-200', 'bytes=-0', `bytes=${'9'.repeat(400)}-`])(
    'cannot satisfy %s',
    (header) => {
      expect(parseByteRange(header, 100)).toEqual({
        type: 'unsatisfiable',
        contentRange: 'bytes */100',
      });
    },
  );

  it.each([
    null,
    undefined,
    '',
    'bytes',
    'bytes=',
    'bytes=-',
    'bytes=5-4',
    'bytes=a-b',
    'bytes=1.5-2',
    'bytes=--5',
    'bytes=+1-2',
    'bytes=0-1,5-6',
    'items=0-5',
    '0-5',
  ])('ignores %s', (header) => {
    expect(parseByteRange(header, 100)).toEqual({ type: 'none' });
  });

  it('has nothing to give of an empty body, and refuses a bad size', () => {
    for (const header of ['bytes=0-', 'bytes=-5']) {
      expect(parseByteRange(header, 0)).toMatchObject({ contentRange: 'bytes */0' });
    }
    for (const size of [-1, 1.5, Number.NaN]) {
      expect(() => parseByteRange('bytes=0-', size)).toThrow(RangeError);
    }
  });
});
