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
    <section style={{
      border: '1px solid #e5e7eb',
      borderRadius: 12,
      padding: 16,
      display: 'flex',
      flexDirection: 'column',
      gap: 12,
    }}>
      <strong>Product &amp; Service Photos</strong>

      <small>
        {loaded
          ? `${images.length}/${MAX_IMAGES} images`
          : 'Gallery not loaded'}
      </small>

      <small>
        Showcase products, completed work, or available services.
      </small>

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
        <span>No gallery images uploaded.</span>
      )}

      <div style={{
        display: 'flex',
        flexWrap: 'wrap',
        gap: 12,
      }}>
        {images.map((image, index) => (
          <div
            key={image.image_id}
            style={{
              width: 180,
              padding: 8,
              border: '1px solid #e5e7eb',
              borderRadius: 10,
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
                  height: 140,
                  objectFit: 'contain',
                  background: '#f9fafb',
                  borderRadius: 8,
                }}
              />
            ) : (
              <small>Preview unavailable.</small>
            )}

            <small>Image {index + 1}</small>

            {!disabled && (
              <>
                <button
                  type="button"
                  disabled={blocked || !!pending}
                  onClick={() => choose(image.image_id)}
                >
                  Replace
                </button>

                <button
                  type="button"
                  disabled={blocked || !!pending}
                  onClick={() => remove(image.image_id)}
                >
                  Remove
                </button>

                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    disabled={
                      blocked || !!pending || index === 0
                    }
                    onClick={() => move(index, -1)}
                  >
                    Move left
                  </button>

                  <button
                    type="button"
                    disabled={
                      blocked ||
                      !!pending ||
                      index === images.length - 1
                    }
                    onClick={() => move(index, 1)}
                  >
                    Move right
                  </button>
                </div>
              </>
            )}
          </div>
        ))}
      </div>

      {pending && !disabled && (
        <div style={{
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'flex-start',
          gap: 8,
        }}>
          <strong>
            {pending.imageId
              ? 'Replacement preview'
              : 'New image preview'}
          </strong>

          <img
            src={pending.preview}
            alt="Pending gallery image"
            style={{
              width: 160,
              height: 160,
              objectFit: 'contain',
            }}
          />

          <button
            type="button"
            disabled={blocked}
            onClick={save}
          >
            Save image
          </button>

          <button
            type="button"
            disabled={busy}
            onClick={() => setPending(null)}
          >
            Cancel
          </button>
        </div>
      )}

      <div style={{ display: 'flex', gap: 8 }}>
        {!disabled && (
          <button
            type="button"
            disabled={
              blocked ||
              !!pending ||
              images.length >= MAX_IMAGES
            }
            onClick={() => choose(null)}
          >
            Add image
          </button>
        )}

        <button
          type="button"
          disabled={busy || !!pending}
          onClick={() => void refresh()}
        >
          Refresh gallery
        </button>
      </div>

      <small>
        JPEG, PNG or WebP. Maximum original size: 10 MB.
      </small>

      {disabled && <small>Gallery editing unavailable.</small>}
      {busy && <small role="status">Processing gallery...</small>}
      {message && <small role="status">{message}</small>}
    </section>
  );
}
