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
  onChanged: (profile: CommunityAdminProfile) => void;
};

export default function CommunityProfileImage({
  profileId,
  disabled = false,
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

    setBusy(true);
    setPreview(null);
    setPending(null);
    setMessage('');

    getAdminCommunityProfileImage(profileId)
      .then(result => {
        if (!active) return;

        if (!result.ok) {
          setMessage(result.message);
          return;
        }

        setPreview(
          result.image
            ? communityImagePreview(result.image.image_data)
            : null
        );
      })
      .catch(() => {
        if (active) setMessage('Unable to load profile image.');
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
    <section style={{
      border: '1px solid #e5e7eb',
      borderRadius: 12,
      padding: 16,
      display: 'flex',
      flexDirection: 'column',
      gap: 12,
    }}>
      <strong>Profile photo or business logo</strong>

      {displayed ? (
        <img
          src={displayed}
          alt="Profile image preview"
          style={{
            width: 112,
            height: 112,
            objectFit: 'contain',
            borderRadius: 12,
            background: '#ffffff',
            border: '1px solid #e5e7eb',
          }}
        />
      ) : (
        <span>No profile image uploaded.</span>
      )}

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
          onClick={() => input.current?.click()}
        >
          {preview ? 'Replace image' : 'Choose image'}
        </button>

        {pending && (
          <>
            <button
              type="button"
              disabled={blocked}
              onClick={() => void upload()}
            >
              Save image
            </button>

            <button
              type="button"
              disabled={blocked}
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
            onClick={() => void remove()}
          >
            Remove image
          </button>
        )}
      </div>

      <small>JPEG, PNG or WebP. Maximum original size: 10 MB.</small>

      {busy && <small role="status">Processing image...</small>}
      {message && <small role="status">{message}</small>}
    </section>
  );
}
