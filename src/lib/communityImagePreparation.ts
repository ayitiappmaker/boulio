const MAX_DIMENSION = 512;
const MAX_IMAGE_BYTES = 256000;
const MAX_SOURCE_BYTES = 10000000;

export async function prepareCommunityImage(file: File) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Select a JPEG, PNG or WebP image.');
  }

  if (file.size < 1 || file.size > MAX_SOURCE_BYTES) {
    throw new Error('Select an image smaller than 10 MB.');
  }

  const url = URL.createObjectURL(file);

  try {
    const image = new Image();
    image.src = url;
    await image.decode();

    const scale = Math.min(
      1,
      MAX_DIMENSION / image.naturalWidth,
      MAX_DIMENSION / image.naturalHeight
    );

    const canvas = document.createElement('canvas');

    canvas.width = Math.max(
      1, Math.round(image.naturalWidth * scale)
    );

    canvas.height = Math.max(
      1, Math.round(image.naturalHeight * scale)
    );

    const context = canvas.getContext('2d');

    if (!context) {
      throw new Error('Image processing is unavailable.');
    }

    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);

    context.drawImage(
      image, 0, 0, canvas.width, canvas.height
    );

    for (const quality of [0.85, 0.70, 0.55, 0.40]) {
      const preview = canvas.toDataURL('image/jpeg', quality);

      if (!preview.startsWith('data:image/jpeg;base64,')) {
        throw new Error('JPEG conversion is unavailable.');
      }

      const base64 = preview.split(',')[1];
      const size = atob(base64).length;

      if (size <= MAX_IMAGE_BYTES) {
        return {
          base64,
          preview,
          width: canvas.width,
          height: canvas.height,
          size,
        };
      }
    }

    throw new Error('Unable to compress the selected image.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function communityImagePreview(hex: string): string {
  if (
    hex.length > 512002 ||
    !/^\\x(?:[0-9a-fA-F]{2})+$/.test(hex)
  ) {
    throw new Error('Invalid stored image.');
  }

  let binary = '';

  for (let index = 2; index < hex.length; index += 2) {
    binary += String.fromCharCode(
      parseInt(hex.slice(index, index + 2), 16)
    );
  }

  return `data:image/jpeg;base64,${btoa(binary)}`;
}
