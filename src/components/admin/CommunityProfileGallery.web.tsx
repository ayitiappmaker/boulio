import { useEffect, useRef, useState } from 'react';

import {
  listAdminCommunityGalleryImages,
  getAdminCommunityGalleryImage,
  addAdminCommunityGalleryImage,
  replaceAdminCommunityGalleryImage,
  removeAdminCommunityGalleryImage,
  reorderAdminCommunityGalleryImages,
  type CommunityAdminGalleryImage,
} from '@/lib/adminCommunity';

import {
  prepareCommunityImage,
  communityImagePreview,
} from '@/lib/communityImagePreparation';

type Props = {
  profileId: string;
  disabled?: boolean;
};

type GalleryItem = CommunityAdminGalleryImage & {
  preview: string | null;
};

type PendingImage = {
  base64: string;
  preview: string;
  imageId: string | null;
};

const MAX_IMAGES = 5;

export default function CommunityProfileGallery({
  profileId,
  disabled = false,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const generation = useRef(0);
  const target = useRef<string | null>(null);

  const [images, setImages] = useState<GalleryItem[]>([]);
  const [pending, setPending] = useState<PendingImage | null>(null);
  const [busy, setBusy] = useState(true);
  const [loaded, setLoaded] = useState(false);
  const [message, setMessage] = useState('');

  async function loadPreviews(
    metadata: CommunityAdminGalleryImage[]
  ): Promise<GalleryItem[]> {
    return Promise.all(
      [...metadata]
        .sort((a, b) => a.position - b.position)
        .map(async image => {
          try {
            const result = await getAdminCommunityGalleryImage(
              profileId,
              image.image_id
            );

            return {
              ...image,
              preview: result.ok
                ? communityImagePreview(result.image.image_data)
                : null,
            };
          } catch {
            return { ...image, preview: null };
          }
        })
    );
  }

  async function refresh() {
    const version = generation.current;

    if (lock.current) return;

    lock.current = true;
    setBusy(true);
    setMessage('');
    setLoaded(false);

    try {
      const result = await listAdminCommunityGalleryImages(
        profileId
      );

      if (version !== generation.current) return;

      if (!result.ok) {
        setMessage(result.message);
        return;
      }

      const items = await loadPreviews(result.images);

      if (version !== generation.current) return;

      setImages(items);
      setLoaded(true);
    } catch {
      if (version === generation.current) {
        setMessage('Unable to load gallery.');
      }
    } finally {
      if (version === generation.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    generation.current += 1;
    lock.current = false;

    setImages([]);
    setPending(null);
    setLoaded(false);

    void refresh();

    return () => {
      generation.current += 1;
    };
  }, [profileId]);

  const blocked = disabled || busy || !loaded;

  function choose(imageId: string | null) {
    if (blocked || lock.current || pending) return;

    if (!imageId && images.length >= MAX_IMAGES) return;

    target.current = imageId;
    input.current?.click();
  }

  async function selectFile(file?: File) {
    if (!file || blocked || lock.current) return;

    const version = generation.current;
    const imageId = target.current;

    lock.current = true;
    setBusy(true);
    setMessage('');

    try {
      const prepared = await prepareCommunityImage(file);

      if (version !== generation.current) return;

      setPending({
        base64: prepared.base64,
        preview: prepared.preview,
        imageId,
      });
    } catch (error) {
      if (version === generation.current) {
        setMessage(
          error instanceof Error
            ? error.message
            : 'Unable to prepare image.'
        );
      }
    } finally {
      if (version === generation.current) {
        lock.current = false;
        setBusy(false);

        if (input.current) input.current.value = '';
      }
    }
  }

  async function mutate(
    action: () => ReturnType<
      typeof addAdminCommunityGalleryImage
    >,
    successMessage: string
  ) {
    if (blocked || lock.current) return;

    const version = generation.current;

    lock.current = true;
    setBusy(true);
    setMessage('');

    try {
      const result = await action();

      if (version !== generation.current) return;

      if (!result.ok) {
        setPending(null);
        setLoaded(false);
        setMessage(
          `${result.message} Refresh gallery before retrying.`
        );
        return;
      }

      setPending(null);

      const items = await loadPreviews(result.images);

      if (version !== generation.current) return;

      setImages(items);
      setMessage(successMessage);
    } catch {
      if (version === generation.current) {
        setPending(null);
        setLoaded(false);
        setMessage(
          'Unable to confirm the change. Refresh gallery before retrying.'
        );
      }
    } finally {
      if (version === generation.current) {
        lock.current = false;
        setBusy(false);
      }
    }
  }

  function save() {
    if (!pending) return;

    const item = pending;

    void mutate(
      () => item.imageId
        ? replaceAdminCommunityGalleryImage(
            profileId,
            item.imageId,
            item.base64
          )
        : addAdminCommunityGalleryImage(
            profileId,
            item.base64
          ),
      item.imageId ? 'Image replaced.' : 'Image added.'
    );
  }

  function remove(imageId: string) {
    if (blocked || pending || lock.current) return;

    if (!window.confirm('Remove this gallery image?')) return;

    void mutate(
      () => removeAdminCommunityGalleryImage(
        profileId,
        imageId
      ),
      'Image removed.'
    );
  }

  function move(index: number, direction: number) {
    if (blocked || pending || lock.current) return;

    const destination = index + direction;

    if (destination < 0 || destination >= images.length) {
      return;
    }

    const ids = images.map(image => image.image_id);

    [ids[index], ids[destination]] = [
      ids[destination],
      ids[index],
    ];

    void mutate(
      () => reorderAdminCommunityGalleryImages(
        profileId,
        ids
      ),
      'Gallery order saved.'
    );
  }

  return (
    <section style={mediaPanel}>
      <div style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 8,
        marginBottom: 16,
      }}>
        <div style={{ flex: '1 1 180px' }}>
          <strong>Product &amp; service photos</strong>
          <div style={{ ...mutedText, marginTop: 4 }}>
            {loaded
              ? `${images.length} of ${MAX_IMAGES} images`
              : 'Gallery not loaded'}
          </div>
        </div>

        <button
          type="button"
          disabled={busy || !!pending}
          style={mediaButton}
          onClick={() => void refresh()}
        >
          Refresh
        </button>

        {!disabled && (
          <button
            type="button"
            disabled={
              blocked ||
              !!pending ||
              images.length >= MAX_IMAGES
            }
            style={{
              ...primaryButton,
              opacity: blocked || !!pending ||
                images.length >= MAX_IMAGES ? 0.45 : 1,
            }}
            onClick={() => choose(null)}
          >
            + Add image
          </button>
        )}
      </div>

      <input
        ref={input}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        style={{ display: 'none' }}
        disabled={blocked}
        onChange={event => {
          void selectFile(event.target.files?.[0]);
        }}
      />

      {loaded && images.length === 0 && (
        <div style={mutedText}>
          No gallery images uploaded.
        </div>
      )}

      <div style={{
        display: 'grid',
        gridTemplateColumns:
          'repeat(auto-fill, minmax(180px, 1fr))',
        gap: 12,
      }}>
        {images.map((image, index) => (
          <div
            key={image.image_id}
            style={{
              minWidth: 0,
              padding: 8,
              border: '1px solid #e5e7eb',
              borderRadius: 9,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            {image.preview ? (
              <img
                src={image.preview}
                alt={`Gallery image ${index + 1}`}
                style={{
                  width: '100%',
                  height: 132,
                  objectFit: 'contain',
                  background: '#f5f7f6',
                  borderRadius: 6,
                }}
              />
            ) : (
              <div style={{
                ...mutedText,
                height: 132,
                display: 'grid',
                placeItems: 'center',
                background: '#f5f7f6',
              }}>
                Preview unavailable
              </div>
            )}

            <small style={mutedText}>
              Image {index + 1}
            </small>

            {!disabled && (
              <div style={{
                display: 'flex',
                alignItems: 'center',
                gap: 5,
              }}>
                <button
                  type="button"
                  aria-label="Move image left"
                  title="Move left"
                  disabled={blocked || !!pending || index === 0}
                  style={{
                    ...mediaButton,
                    padding: '5px 8px',
                    opacity: blocked || !!pending ||
                      index === 0 ? 0.35 : 1,
                  }}
                  onClick={() => move(index, -1)}
                >
                  ‹
                </button>

                <button
                  type="button"
                  aria-label="Move image right"
                  title="Move right"
                  disabled={
                    blocked ||
                    !!pending ||
                    index === images.length - 1
                  }
                  style={{
                    ...mediaButton,
                    padding: '5px 8px',
                    opacity: blocked || !!pending ||
                      index === images.length - 1 ? 0.35 : 1,
                  }}
                  onClick={() => move(index, 1)}
                >
                  ›
                </button>

                <div style={{ flex: 1 }} />

                <button
                  type="button"
                  aria-label="Replace image"
                  title="Replace image"
                  disabled={blocked || !!pending}
                  style={{
                    ...mediaButton,
                    padding: '5px 8px',
                    opacity: blocked || pending ? 0.35 : 1,
                  }}
                  onClick={() => choose(image.image_id)}
                >
                  ✎
                </button>

                <button
                  type="button"
                  aria-label="Remove image"
                  title="Remove image"
                  disabled={blocked || !!pending}
                  style={{
                    ...dangerButton,
                    padding: '5px 8px',
                    opacity: blocked || pending ? 0.35 : 1,
                  }}
                  onClick={() => remove(image.image_id)}
                >
                  ×
                </button>
              </div>
            )}
          </div>
        ))}
      </div>

      {pending && !disabled && (
        <div style={{
          display: 'flex',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: 12,
          marginTop: 16,
          padding: 12,
          background: '#f5f7f6',
          borderRadius: 8,
        }}>
          <img
            src={pending.preview}
            alt="Pending gallery image"
            style={{
              width: 100,
              height: 100,
              objectFit: 'contain',
              borderRadius: 6,
            }}
          />

          <strong style={{ flex: '1 1 140px' }}>
            {pending.imageId
              ? 'Replacement preview'
              : 'New image preview'}
          </strong>

          <button
            type="button"
            disabled={blocked}
            style={primaryButton}
            onClick={save}
          >
            Save image
          </button>

          <button
            type="button"
            disabled={busy}
            style={mediaButton}
            onClick={() => setPending(null)}
          >
            Cancel
          </button>
        </div>
      )}

      <div style={{ ...mutedText, marginTop: 12 }}>
        JPEG, PNG or WebP · Max 10 MB per image
      </div>

      {disabled && (
        <small style={mutedText}>
          Gallery editing unavailable.
        </small>
      )}
      {busy && <small role="status">Processing gallery...</small>}
      {message && (
        <div role="status" style={{
          ...mutedText,
          marginTop: 8,
        }}>
          {message}
        </div>
      )}
    </section>
  );
}

const mediaButton = {
  border: '1px solid #dfe5e2',
  borderRadius: 7,
  padding: '8px 12px',
  background: '#ffffff',
  color: '#20352f',
  fontSize: 13,
  fontWeight: 500,
  cursor: 'pointer',
};

const primaryButton = {
  ...mediaButton,
  background: '#09664f',
  borderColor: '#09664f',
  color: '#ffffff',
};

const dangerButton = {
  ...mediaButton,
  color: '#b42318',
};

const mutedText = {
  color: '#64716c',
  fontSize: 12,
  lineHeight: 1.5,
};

const mediaPanel = {
  border: '1px solid #e5e7eb',
  borderRadius: 10,
  padding: 16,
  color: '#20352f',
};
