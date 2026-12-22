import { useEffect, useRef, useState } from 'react';
import CommunityProfileEditor from '@/components/admin/CommunityProfileEditor';
import CommunityProfileImage from '@/components/admin/CommunityProfileImage';
import CommunityProfileGallery from '@/components/admin/CommunityProfileGallery';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { Colors } from '@/constants/theme';
import {
  fetchAdminCommunityOverview,
  listAdminCommunityProfiles,
  getAdminCommunityProfile,
  createAdminCommunityProfile,
  recordAdminCommunityConsent,
  publishAdminCommunityProfile,
  unpublishAdminCommunityProfile,
  archiveAdminCommunityProfile,
  setAdminCommunityActivation,
  updateAdminCommunityProfile,
  type CommunityAdminProfileInput,
  type CommunityAdminOverview,
  type CommunityAdminProfile,
  type CommunityAdminConsent,
  type CommunityPublicationStatus,
} from '@/lib/adminCommunity';

const color = Colors.light;

type Filter = 'all' | CommunityPublicationStatus;

const filters: Filter[] = [
  'all',
  'draft',
  'published',
  'archived',
];

export default function CommunityOperations() {
  const [overview, setOverview] =
    useState<CommunityAdminOverview | null>(null);

  const [profiles, setProfiles] =
    useState<CommunityAdminProfile[]>([]);

  const [selected, setSelected] =
    useState<CommunityAdminProfile | null>(null);

  const [consent, setConsent] =
    useState<CommunityAdminConsent | null>(null);

  const [editorMode, setEditorMode] =
    useState<'create' | 'edit' | null>(null);

  const [saving, setSaving] = useState(false);
  const [activationTarget, setActivationTarget] =
    useState<boolean | null>(null);
  const [activationConfirmation, setActivationConfirmation] =
    useState('');
  const [consentEditing, setConsentEditing] = useState(false);
  const [consentEvidence, setConsentEvidence] = useState('');
  const [consentDate, setConsentDate] = useState('');
  const [publicConsent, setPublicConsent] = useState(false);
  const [publicationAction, setPublicationAction] =
    useState<'publish' | 'unpublish' | 'archive' | null>(null);
  const saveLock = useRef(false);
  const [message, setMessage] = useState<string | null>(null);

  const [filter, setFilter] = useState<Filter>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    setError(null);
    setOverview(null);
    setProfiles([]);
    setSelected(null);
    setConsent(null);

    try {
      const [summary, directory] = await Promise.all([
        fetchAdminCommunityOverview(),
        listAdminCommunityProfiles(),
      ]);

      if (!summary.ok) {
        setError(summary.code);
        return;
      }

      if (!directory.ok) {
        setError(directory.code);
        return;
      }

      setOverview(summary);
      setProfiles(directory.profiles);
    } catch {
      setError('Community administration is unavailable.');
    } finally {
      setLoading(false);
    }
  }

  async function openProfile(id: string) {
    setDetailLoading(true);
    setSelected(null);
    setConsent(null);
    setError(null);

    try {
      const result = await getAdminCommunityProfile(id);

      if (!result.ok) {
        setError(result.code);
        return;
      }

      setSelected(result.profile);
      setConsent(result.consent);
    } catch {
      setError('Profile details are unavailable.');
    } finally {
      setDetailLoading(false);
    }
  }

  function closeActivationConfirmation() {
    setActivationTarget(null);
    setActivationConfirmation('');
  }

  async function confirmActivation() {
    if (
      activationTarget === null ||
      !overview ||
      saveLock.current
    ) return;

    const target = activationTarget;
    const required = target ? 'ENABLE' : 'DISABLE';

    if (activationConfirmation.trim() !== required) {
      setError(`Type ${required} to confirm.`);
      return;
    }

    saveLock.current = true;
    setSaving(true);
    setError(null);
    setMessage(null);

    try {
      const result = await setAdminCommunityActivation(target);

      if (!result.ok) {
        setError(
          result.code === 'RESTRICTED_CONSENT_LISTINGS'
            ? 'Community cannot be enabled while published profiles lack public-display consent.'
            : result.code
        );
        return;
      }

      closeActivationConfirmation();

      setMessage(
        result.enabled
          ? 'Community access enabled.'
          : 'Community access disabled.'
      );

      await load();
    } catch {
      setError('Community activation could not be updated.');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  async function confirmPublicationAction() {
    if (!selected || !publicationAction || saveLock.current) return;

    const action = publicationAction;
    const profileId = selected.id;

    if (
      action === 'publish' &&
      (
        selected.publication_status !== 'draft' ||
        consent?.public_display_consent !== true
      )
    ) {
      setError('A draft profile requires public-display consent before publication.');
      return;
    }

    if (
      action === 'unpublish' &&
      selected.publication_status !== 'published'
    ) return;

    if (selected.publication_status === 'archived') return;

    saveLock.current = true;
    setSaving(true);
    setError(null);
    setMessage(null);

    try {
      const result =
        action === 'publish'
          ? await publishAdminCommunityProfile(profileId)
          : action === 'unpublish'
            ? await unpublishAdminCommunityProfile(profileId)
            : await archiveAdminCommunityProfile(profileId);

      if (!result.ok) {
        setError(
          result.code === 'PUBLIC_CONSENT_REQUIRED'
            ? 'Public-display authorization is required before publishing.'
            : result.code
        );
        return;
      }

      setPublicationAction(null);

      setMessage(
        action === 'publish'
          ? 'Profile published.'
          : action === 'unpublish'
            ? 'Profile returned to draft.'
            : 'Profile archived.'
      );

      await load();
      await openProfile(profileId);
    } catch {
      setError('Publication action could not be completed.');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  function openConsentEditor() {
    setConsentEvidence('');
    setConsentDate('');
    setPublicConsent(false);
    setError(null);
    setMessage(null);
    setConsentEditing(true);
  }

  function closeConsentEditor() {
    setConsentEditing(false);
    setConsentEvidence('');
    setConsentDate('');
    setPublicConsent(false);
  }

  async function saveConsent() {
    if (!selected || saveLock.current || !consentEditing) return;

    const evidence = consentEvidence.trim();
    const date = consentDate.trim();

    if (!evidence || evidence.length > 1000) {
      setError('Consent evidence must contain 1–1,000 characters.');
      return;
    }

    const timestamp = Date.parse(date);

    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
      !Number.isFinite(timestamp) ||
      new Date(timestamp).toISOString().slice(0, 10) !== date ||
      date > new Date().toISOString().slice(0, 10)
    ) {
      setError('Enter a valid consent date in YYYY-MM-DD format, not in the future.');
      return;
    }

    saveLock.current = true;
    setSaving(true);
    setError(null);
    setMessage(null);

    try {
      const result = await recordAdminCommunityConsent(
        selected.id,
        {
          consent_record: evidence,
          consented_at: new Date(timestamp).toISOString(),
          public_display_consent: publicConsent,
        }
      );

      if (!result.ok) {
        setError(result.code);
        return;
      }

      setConsent(result.consent);
      closeConsentEditor();
      setMessage('Consent record saved.');
    } catch {
      setError('Consent could not be recorded.');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  async function saveProfile(input: CommunityAdminProfileInput) {
    if (saveLock.current || !editorMode) return;
    if (editorMode === 'edit' && !selected) return;

    saveLock.current = true;
    setSaving(true);
    setError(null);
    setMessage(null);

    try {
      const result = editorMode === 'edit' && selected
        ? await updateAdminCommunityProfile(selected.id, input)
        : await createAdminCommunityProfile(input);

      if (!result.ok) {
        setError(result.code);
        return;
      }

      const profileId = result.profile.id;

      setEditorMode(null);
      setMessage(
        editorMode === 'create'
          ? 'Draft profile created.'
          : 'Profile updated.'
      );

      await load();
      await openProfile(profileId);
    } catch {
      setError('Profile could not be saved.');
    } finally {
      saveLock.current = false;
      setSaving(false);
    }
  }

  useEffect(() => {
    void load();
  }, []);

  const busy = loading || detailLoading || saving;
  const query = search.trim().toLowerCase();

  const visibleProfiles = profiles.filter(profile => {
    if (
      filter !== 'all' &&
      profile.publication_status !== filter
    ) return false;

    return !query || [
      profile.professional_name,
      profile.business_name,
      profile.city,
      profile.state,
      profile.category,
      profile.subcategory,
    ].some(value =>
      value?.toLowerCase().includes(query)
    );
  });

  return (
    <View style={styles.container}>
      <Text style={styles.heading}>Community</Text>
      <Text style={styles.muted}>
        Manage business listings and publication consent.
      </Text>

      {busy && <ActivityIndicator color={color.primary} />}

      {message && (
        <Text style={styles.muted}>{message}</Text>
      )}

      {error && (
        <Text style={styles.error}>{error}</Text>
      )}

      <Pressable
        disabled={busy || editorMode !== null || consentEditing || publicationAction !== null || activationTarget !== null}
        onPress={() => void load()}
        style={styles.button}
      >
        <Text style={styles.buttonText}>Refresh Community</Text>
      </Pressable>

      {overview && (
        <View style={styles.card}>
          <Text style={styles.title}>Overview</Text>

          <Text style={styles.muted}>
            Community access: {
              overview.enabled ? 'Enabled' : 'Disabled'
            }
          </Text>

          <View style={styles.stats}>
            {(['draft', 'published', 'archived'] as const)
              .map(status => (
                <View key={status} style={styles.stat}>
                  <Text style={styles.statNumber}>
                    {overview.counts[status]}
                  </Text>
                  <Text style={styles.muted}>{status}</Text>
                </View>
              ))}
          </View>
        </View>
      )}

      {overview && !editorMode && !consentEditing && !publicationAction && (
        <View style={styles.card}>
          <Text style={styles.title}>Community activation</Text>

          <Text style={styles.status}>
            Current status: {overview.enabled ? 'Enabled' : 'Disabled'}
          </Text>

          <Text style={styles.muted}>
            Activation controls public Community access.
            It does not change individual profile publication status.
          </Text>

          {activationTarget === null ? (
            <Pressable
              disabled={busy}
              onPress={() => {
                setError(null);
                setMessage(null);
                setActivationConfirmation('');
                setActivationTarget(!overview.enabled);
              }}
              style={styles.button}
            >
              <Text style={
                overview.enabled ? styles.error : styles.buttonText
              }>
                {overview.enabled
                  ? 'Disable Community'
                  : 'Enable Community'}
              </Text>
            </Pressable>
          ) : (
            <View style={styles.card}>
              <Text style={styles.title}>
                Confirm {activationTarget ? 'activation' : 'deactivation'}
              </Text>

              <Text style={styles.muted}>
                {activationTarget
                  ? 'Published profiles with public-display consent will become publicly accessible.'
                  : 'Public Community access will be disabled. Existing profiles and consent records will be preserved.'}
              </Text>

              <Text style={styles.muted}>
                Type {activationTarget ? 'ENABLE' : 'DISABLE'} to confirm.
              </Text>

              <TextInput
                editable={!busy}
                value={activationConfirmation}
                onChangeText={setActivationConfirmation}
                autoCapitalize="characters"
                autoCorrect={false}
                placeholder={activationTarget ? 'ENABLE' : 'DISABLE'}
                placeholderTextColor={color.muted}
                style={styles.input}
              />

              <Pressable
                disabled={
                  busy ||
                  activationConfirmation.trim() !==
                    (activationTarget ? 'ENABLE' : 'DISABLE')
                }
                onPress={() => void confirmActivation()}
                style={styles.button}
              >
                <Text style={styles.buttonText}>
                  {saving ? 'Processing...' : 'Confirm change'}
                </Text>
              </Pressable>

              <Pressable
                disabled={busy}
                onPress={() => {
                  closeActivationConfirmation();
                  setError(null);
                }}
                style={styles.button}
              >
                <Text style={styles.muted}>Cancel</Text>
              </Pressable>
            </View>
          )}
        </View>
      )}

      {overview && !editorMode && !consentEditing && !publicationAction && activationTarget === null && (
        <Pressable
          disabled={busy}
          onPress={() => {
            setSelected(null);
            setConsent(null);
            setError(null);
            setMessage(null);
            setEditorMode('create');
          }}
          style={styles.button}
        >
          <Text style={styles.buttonText}>Create profile</Text>
        </Pressable>
      )}

      {editorMode && (
        <CommunityProfileEditor
          key={editorMode === 'edit' ? selected?.id : 'create'}
          initial={editorMode === 'edit' ? selected ?? undefined : undefined}
          busy={busy}
          onSave={saveProfile}
          onCancel={() => {
            setEditorMode(null);
            setError(null);
          }}
        />
      )}

      {overview && !editorMode && !consentEditing && !publicationAction && activationTarget === null && (
        <View style={styles.card}>
          <Text style={styles.title}>Profile directory</Text>

          <TextInput
            value={search}
            onChangeText={setSearch}
            placeholder="Search name, business or city"
            placeholderTextColor={color.muted}
            style={styles.input}
          />

          <View style={styles.filters}>
            {filters.map(status => (
              <Pressable
                key={status}
                onPress={() => setFilter(status)}
                style={[
                  styles.filter,
                  filter === status && styles.activeFilter,
                ]}
              >
                <Text style={[
                  styles.filterText,
                  filter === status && styles.activeFilterText,
                ]}>
                  {status}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={styles.muted}>
            Showing {visibleProfiles.length} of {profiles.length}
            {' '}loaded profiles
          </Text>

          {profiles.length === 200 && (
            <Text style={styles.muted}>
              Directory limited to the latest 200 profiles.
            </Text>
          )}

          {visibleProfiles.length === 0 && (
            <Text style={styles.muted}>No matching profiles.</Text>
          )}

          {visibleProfiles.map(profile => (
            <Pressable
              key={profile.id}
              disabled={busy}
              onPress={() => void openProfile(profile.id)}
              style={styles.profile}
            >
              <Text style={styles.title}>
                {profile.professional_name}
              </Text>

              {!!profile.business_name && (
                <Text style={styles.muted}>
                  {profile.business_name}
                </Text>
              )}

              <Text style={styles.muted}>
                {profile.city}, {profile.state}
                {' · '}{profile.category}
              </Text>

              <Text style={styles.status}>
                {profile.publication_status}
              </Text>

              <Text style={styles.buttonText}>View profile</Text>
            </Pressable>
          ))}
        </View>
      )}

      {selected && !editorMode && activationTarget === null && (
        <View style={styles.card}>
          <Text style={styles.title}>Profile details</Text>

          <Text style={styles.title}>
            {selected.professional_name}
          </Text>

          <Text style={styles.muted}>
            {selected.business_name || 'No business name'}
          </Text>

          <Text style={styles.muted}>
            {selected.city}, {selected.state}
          </Text>

          <Text style={styles.muted}>
            {selected.category} / {selected.subcategory}
          </Text>

          <Text style={styles.muted}>
            {selected.service_description}
          </Text>

          <CommunityProfileImage
            key={selected.id}
            profileId={selected.id}
            disabled={
              busy ||
              consentEditing ||
              publicationAction !== null ||
              selected.publication_status === 'archived'
            }
            onChanged={profile => {
              setSelected(current =>
                current?.id === profile.id ? profile : current
              );
              setProfiles(current =>
                current.map(item =>
                  item.id === profile.id ? profile : item
                )
              );
            }}
          />

          <CommunityProfileGallery
            key={`gallery-${selected.id}`}
            profileId={selected.id}
            disabled={
              busy ||
              consentEditing ||
              publicationAction !== null ||
              selected.publication_status === 'archived'
            }
          />

          <Text style={styles.status}>
            Publication: {selected.publication_status}
          </Text>

          <Text style={styles.status}>
            Public-display consent: {
              consent?.public_display_consent === true
                ? 'Authorized'
                : 'Not authorized'
            }
          </Text>

          {consent && (
            <>
              <Text style={styles.muted}>
                Consent recorded: {consent.consented_at}
              </Text>
              <Text style={styles.muted}>
                {consent.consent_record}
              </Text>
            </>
          )}

          {selected.publication_status !== 'archived' && !consentEditing && !publicationAction && (
            <Pressable
              disabled={busy}
              onPress={openConsentEditor}
              style={styles.button}
            >
              <Text style={styles.buttonText}>
                {consent ? 'Replace consent record' : 'Record consent'}
              </Text>
            </Pressable>
          )}

          {consentEditing && (
            <View style={styles.card}>
              <Text style={styles.title}>Record authorization</Text>

              <Text style={styles.muted}>
                Record authorization actually obtained from the
                business owner or authorized representative.
                Saving replaces any existing consent record.
              </Text>

              <Text style={styles.muted}>Consent evidence</Text>

              <TextInput
                editable={!busy}
                value={consentEvidence}
                onChangeText={setConsentEvidence}
                multiline
                maxLength={1000}
                placeholder="Describe how authorization was obtained"
                placeholderTextColor={color.muted}
                style={[styles.input, { minHeight: 100 }]}
              />

              <Text style={styles.muted}>
                {consentEvidence.length}/1000
              </Text>

              <Text style={styles.muted}>Date consent was obtained</Text>

              <TextInput
                editable={!busy}
                value={consentDate}
                onChangeText={setConsentDate}
                placeholder="YYYY-MM-DD"
                placeholderTextColor={color.muted}
                maxLength={10}
                style={styles.input}
              />

              <Pressable
                disabled={busy}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: publicConsent, disabled: busy }}
                onPress={() => setPublicConsent(value => !value)}
                style={[
                  styles.filter,
                  { marginTop: 12 },
                  publicConsent && styles.activeFilter,
                ]}
              >
                <Text style={[
                  styles.filterText,
                  publicConsent && styles.activeFilterText,
                ]}>
                  {publicConsent ? '[X]' : '[ ]'} Public-display authorization obtained
                </Text>
              </Pressable>

              <Text style={styles.muted}>
                {publicConsent
                  ? 'This records authorization for public display.'
                  : 'Restricted consent only. Public display is not authorized.'}
              </Text>

              {consent?.public_display_consent && !publicConsent && (
                <Text style={styles.error}>
                  Saving will replace the existing public-display authorization.
                </Text>
              )}

              <Pressable
                disabled={busy}
                onPress={() => void saveConsent()}
                style={styles.button}
              >
                <Text style={styles.buttonText}>
                  {saving ? 'Saving...' : 'Save consent record'}
                </Text>
              </Pressable>

              <Pressable
                disabled={busy}
                onPress={closeConsentEditor}
                style={styles.button}
              >
                <Text style={styles.muted}>Cancel</Text>
              </Pressable>
            </View>
          )}

          {selected.publication_status !== 'archived' && !consentEditing && !publicationAction && (
            <Pressable
              disabled={busy}
              onPress={() => {
                setError(null);
                setMessage(null);
                setEditorMode('edit');
              }}
              style={styles.button}
            >
              <Text style={styles.buttonText}>Edit profile</Text>
            </Pressable>
          )}

          {!consentEditing && !publicationAction && (
            <View style={styles.card}>
              <Text style={styles.title}>Publication controls</Text>

              {selected.publication_status === 'draft' && (
                <>
                  <Pressable
                    disabled={busy || consent?.public_display_consent !== true}
                    onPress={() => {
                      setError(null);
                      setMessage(null);
                      setPublicationAction('publish');
                    }}
                    style={styles.button}
                  >
                    <Text style={
                      consent?.public_display_consent === true
                        ? styles.buttonText
                        : styles.muted
                    }>
                      Publish profile
                    </Text>
                  </Pressable>

                  {consent?.public_display_consent !== true && (
                    <Text style={styles.muted}>
                      Public-display consent is required before publishing.
                    </Text>
                  )}
                </>
              )}

              {selected.publication_status === 'published' && (
                <Pressable
                  disabled={busy}
                  onPress={() => {
                    setError(null);
                    setMessage(null);
                    setPublicationAction('unpublish');
                  }}
                  style={styles.button}
                >
                  <Text style={styles.buttonText}>
                    Unpublish profile
                  </Text>
                </Pressable>
              )}

              {selected.publication_status !== 'archived' && (
                <Pressable
                  disabled={busy}
                  onPress={() => {
                    setError(null);
                    setMessage(null);
                    setPublicationAction('archive');
                  }}
                  style={styles.button}
                >
                  <Text style={styles.error}>Archive profile</Text>
                </Pressable>
              )}

              {selected.publication_status === 'archived' && (
                <Text style={styles.muted}>
                  Archived profiles are read-only.
                </Text>
              )}
            </View>
          )}

          {publicationAction && (
            <View style={styles.card}>
              <Text style={styles.title}>
                Confirm {publicationAction}
              </Text>

              <Text style={styles.muted}>
                Profile: {selected.professional_name}
              </Text>

              <Text style={styles.muted}>
                {publicationAction === 'publish'
                  ? 'This profile becomes eligible for public display when Community access is enabled.'
                  : publicationAction === 'unpublish'
                    ? 'This removes the profile from public display and returns it to draft.'
                    : 'This removes the profile from public display and archives it.'}
              </Text>

              <Pressable
                disabled={busy}
                onPress={() => void confirmPublicationAction()}
                style={styles.button}
              >
                <Text style={styles.buttonText}>
                  {saving ? 'Processing...' : 'Confirm action'}
                </Text>
              </Pressable>

              <Pressable
                disabled={busy}
                onPress={() => {
                  setPublicationAction(null);
                  setError(null);
                }}
                style={styles.button}
              >
                <Text style={styles.muted}>Cancel</Text>
              </Pressable>
            </View>
          )}

          <Pressable
            disabled={busy || consentEditing || publicationAction !== null}
            onPress={() => {
              setSelected(null);
              setConsent(null);
            }}
            style={styles.button}
          >
            <Text style={styles.buttonText}>Close details</Text>
          </Pressable>
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { marginTop: 28 },
  heading: {
    color: color.text,
    fontSize: 24,
    fontWeight: '700',
  },
  title: {
    color: color.text,
    fontSize: 16,
    fontWeight: '600',
  },
  muted: {
    color: color.muted,
    marginTop: 4,
  },
  error: {
    color: color.danger,
    marginTop: 12,
  },
  card: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 12,
    padding: 14,
    marginTop: 12,
    backgroundColor: color.surface,
  },
  stats: {
    flexDirection: 'row',
    marginTop: 12,
    gap: 8,
  },
  stat: {
    flex: 1,
    padding: 10,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
  },
  statNumber: {
    color: color.text,
    fontSize: 22,
    fontWeight: '700',
  },
  button: {
    paddingVertical: 12,
  },
  buttonText: {
    color: color.primary,
    fontWeight: '600',
  },
  input: {
    color: color.text,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    padding: 12,
    marginTop: 12,
  },
  filters: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
    marginVertical: 12,
  },
  filter: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  activeFilter: {
    backgroundColor: color.primary,
    borderColor: color.primary,
  },
  filterText: {
    color: color.text,
    textTransform: 'capitalize',
  },
  activeFilterText: {
    color: '#ffffff',
  },
  profile: {
    borderTopWidth: 1,
    borderColor: color.border,
    paddingVertical: 14,
    marginTop: 8,
    gap: 4,
  },
  status: {
    color: color.text,
    fontWeight: '600',
    marginTop: 8,
    textTransform: 'capitalize',
  },
});
