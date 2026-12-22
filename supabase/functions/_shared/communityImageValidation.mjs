import decode from './vendor/jpeg-js/decoder.mjs';
import encode from './vendor/jpeg-js/encoder.mjs';

export const MAX_IMAGE_BYTES = 256000;
export const MAX_IMAGE_DIMENSION = 512;

export function validateCommunityImage(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    return null;
  }

  if (
    bytes.length < 4 ||
    bytes.length > MAX_IMAGE_BYTES
  ) {
    return null;
  }

  if (
    bytes[0] !== 0xff ||
    bytes[1] !== 0xd8 ||
    bytes[bytes.length - 2] !== 0xff ||
    bytes[bytes.length - 1] !== 0xd9
  ) {
    return null;
  }

  try {
    const image = decode(bytes, {
      useTArray: true,
      formatAsRGBA: true,
      tolerantDecoding: false,
      maxResolutionInMP: 0.262144,
      maxMemoryUsageInMB: 16
    });

    if (
      !Number.isInteger(image.width) ||
      !Number.isInteger(image.height) ||
      image.width < 1 ||
      image.height < 1 ||
      image.width > MAX_IMAGE_DIMENSION ||
      image.height > MAX_IMAGE_DIMENSION ||
      image.data.length !== image.width * image.height * 4
    ) {
      return null;
    }

    for (const quality of [85, 70, 55, 40]) {
      const sanitized = encode({
        width: image.width,
        height: image.height,
        data: image.data
      }, quality).data;

      if (
        sanitized instanceof Uint8Array &&
        sanitized.length > 0 &&
        sanitized.length <= MAX_IMAGE_BYTES
      ) {
        return {
          contentType: 'image/jpeg',
          width: image.width,
          height: image.height,
          size: sanitized.length,
          bytes: sanitized
        };
      }
    }

    return null;
  } catch {
    return null;
  }
}
