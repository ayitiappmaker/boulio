import { useEffect, useRef, useState } from 'react';
import {
  getAdminCommunityProfileImage,
  uploadAdminCommunityProfileImage,
  removeAdminCommunityProfileImage,
  type CommunityAdminProfile,
} from '@/lib/adminCommunity';
import {
  prepareCommunityImage,
  communityImagePreview,
} from '@/lib/communityImagePreparation';

type Props = {
  profileId: string;
  disabled?: boolean;
  onStatusChanged?: (status: 'checking' | 'uploaded' | 'missing' | 'unavailable') => void;
  onChanged: (profile: CommunityAdminProfile) => void;
};

export default function CommunityProfileImage({
  profileId,
  disabled = false,
  onStatusChanged,
  onChanged,
}: Props) {
  const input = useRef<HTMLInputElement>(null);
  const lock = useRef(false);
  const [preview, setPreview] = useState<string | null>(null);
  const [pending, setPending] = useState<{
    base64: string;
    preview: string;
  } | null>(null);
  const [busy, setBusy] = useState(true);
  const [message, setMessage] = useState('');

  useEffect(() => {
    let active = true;
    onStatusChanged?.('checking');

    setBusy(true);
    setPreview(null);
    setPending(null);
    setMessage('');

    getAdminCommunityProfileImage(profileId)
      .then(result => {
        if (!active) return;

        if (!result.ok) {
          setMessage(result.message);
          onStatusChanged?.('unavailable');
          return;
        }

        onStatusChanged?.(result.image ? 'uploaded' : 'missing');
        setPreview(
          result.image
            ? communityImagePreview(result.image.image_data)
            : null
        );
      })
      .catch(() => {
        if (active) {
          setMessage('Unable to load profile image.');
          onStatusChanged?.('unavailable');
        }
      })
      .finally(() => {
        if (active) setBusy(false);
      });

    return () => { active = false; };
  }, [profileId]);

  async function selectFile(file?: File) {
    if (!file || disabled || busy || lock.current) return;

    lock.current = true;
    setBusy(true);
    setMessage('');
    setPending(null);

    try {
      setPending(await prepareCommunityImage(file));
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : 'Unable to prepare image.'
      );
    } finally {
      lock.current = false;
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  }

  async function upload() {
    if (!pending || disabled || busy || lock.current) return;

    lock.current = true;
    setBusy(true);
    setMessage('');

    try {
      const result = await uploadAdminCommunityProfileImage(
        profileId,
        pending.base64
      );

      if (!result.ok) {
        setMessage(result.message);
        return;
      }

      setPreview(pending.preview);
      onStatusChanged?.('uploaded');
      setPending(null);
      onChanged(result.profile);
      setMessage('Profile image saved.');
    } catch {
      setMessage('Unable to save profile image.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  async function remove() {
    if (disabled || busy || lock.current) return;
    if (!window.confirm('Remove this profile image?')) return;

    lock.current = true;
    setBusy(true);
    setMessage('');

    try {
      const result = await removeAdminCommunityProfileImage(
        profileId
      );

      if (!result.ok) {
        setMessage(result.message);
        return;
      }

      setPreview(null);
      onStatusChanged?.('missing');
      setPending(null);
      onChanged(result.profile);
      setMessage('Profile image removed.');
    } catch {
      setMessage('Unable to remove profile image.');
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }

  const blocked = disabled || busy;
  const displayed = pending?.preview ?? preview;

  return (
    <section style={mediaPanel}>
      <div style={{
        display: 'flex',
        alignItems: 'center',
        flexWrap: 'wrap',
        gap: 16,
      }}>
        {displayed ? (
          <img
            src={displayed}
            alt="Profile image preview"
            style={{
              width: 84,
              height: 84,
              objectFit: 'contain',
              borderRadius: 8,
              border: '1px solid #e5e7eb',
            }}
          />
        ) : (
          <div style={{
            width: 84,
            height: 84,
            background: '#f5f7f6',
            borderRadius: 8,
            display: 'grid',
            placeItems: 'center',
            color: '#64716c',
            fontSize: 12,
          }}>
            No photo
          </div>
        )}

        <div style={{ flex: '1 1 200px' }}>
          <strong>Profile photo or business logo</strong>
          <div style={{ ...mutedText, marginTop: 6 }}>
            {busy ? 'Processing image...' :
              pending ? 'Preview ready to save' :
              preview ? 'Profile image uploaded' :
              message ? 'Image unavailable' :
              'No profile image uploaded'}
          </div>
          <div style={mutedText}>
            JPEG, PNG or WebP · Max 10 MB
          </div>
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

        <div style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 8,
        }}>
          <button
            type="button"
            disabled={blocked}
            style={{
              ...primaryButton,
              opacity: blocked ? 0.45 : 1,
            }}
            onClick={() => input.current?.click()}
          >
            {preview ? 'Replace photo' : 'Upload photo'}
          </button>

          {pending && (
            <>
              <button
                type="button"
                disabled={blocked}
                style={primaryButton}
                onClick={() => void upload()}
              >
                Save photo
              </button>
              <button
                type="button"
                disabled={blocked}
                style={mediaButton}
                onClick={() => setPending(null)}
              >
                Cancel
              </button>
            </>
          )}

          {preview && !pending && (
            <button
              type="button"
              disabled={blocked}
              style={{
                ...dangerButton,
                opacity: blocked ? 0.45 : 1,
              }}
              onClick={() => void remove()}
            >
              Remove
            </button>
          )}
        </div>
      </div>

      {busy && <small role="status">Processing image...</small>}
      {message && (
        <div role="status" style={{
          ...mutedText,
          marginTop: 10,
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
