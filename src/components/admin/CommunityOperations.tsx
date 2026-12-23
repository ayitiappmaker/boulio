import { useEffect, useRef, useState } from 'react';
import CommunityProfileEditor from '@/components/admin/CommunityProfileEditor';
import CommunityProfileImage from '@/components/admin/CommunityProfileImage';
import CommunityProfileGallery from '@/components/admin/CommunityProfileGallery';
import {
  ActivityIndicator,
  useWindowDimensions,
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
  const { width } = useWindowDimensions();
  const compactDirectory = width < 1100;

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
  const [profileImageStatus, setProfileImageStatus] = useState<{
    profileId: string;
    status: 'checking' | 'uploaded' | 'missing' | 'unavailable';
  } | null>(null);

  const [activationTarget, setActivationTarget] =
    useState<boolean | null>(null);
  const [activationConfirmation, setActivationConfirmation] =
    useState('');
  const [profileTab, setProfileTab] =
    useState<'overview' | 'photos' | 'publication'>('overview');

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
    setProfileTab('overview');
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
      <View style={styles.managementHeader}>
        <Text style={styles.managementTitle}>
          Community Management
        </Text>
        <View style={styles.managementActions}>
<Pressable
        disabled={busy || editorMode !== null || consentEditing || publicationAction !== null || activationTarget !== null}
        onPress={() => void load()}
        style={styles.managementRefresh}
      >
        <Text style={styles.buttonText}>Refresh</Text>
      </Pressable>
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
          style={styles.managementCreate}
        >
          <Text style={styles.managementCreateText}>+ Create profile</Text>
        </Pressable>
      )}
        </View>
      </View>

      {busy && <ActivityIndicator color={color.primary} />}

      {message && (
        <Text style={styles.muted}>{message}</Text>
      )}

      {error && (
        <Text style={styles.error}>{error}</Text>
      )}



      {overview && !selected && !editorMode && (
        <View style={styles.managementMetrics}>
          {[
            {
              label: 'Total profiles',
              value: overview.counts.draft +
                overview.counts.published +
                overview.counts.archived,
            },
            { label: 'Published', value: overview.counts.published },
            { label: 'Draft', value: overview.counts.draft },
            { label: 'Archived', value: overview.counts.archived },
          ].map(metric => (
            <View key={metric.label} style={styles.managementMetric}>
              <Text style={styles.managementMetricLabel}>
                {metric.label}
              </Text>
              <Text style={styles.statNumber}>{metric.value}</Text>
            </View>
          ))}
        </View>
      )}

      {overview && !selected && !editorMode && !consentEditing && !publicationAction && (
        <View style={styles.card}>
          <View style={styles.activationHeading}>
            <View style={{ flex: 1 }}>
              <Text style={styles.title}>Community activation</Text>
              <Text style={[
                styles.activationStatus,
                { color: overview.enabled ? color.primary : color.muted },
              ]}>
                {overview.enabled ? '● Enabled' : '● Disabled'}
              </Text>
              <Text style={styles.muted}>
                Controls public access, not individual publication status.
              </Text>
            </View>
          {activationTarget === null ? (
            <Pressable
              disabled={busy}
              onPress={() => {
                setError(null);
                setMessage(null);
                setActivationConfirmation('');
                setActivationTarget(!overview.enabled);
              }}
              style={styles.managementRefresh}
            >
              <Text style={
                overview.enabled ? styles.activationDanger : styles.buttonText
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
          </View>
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

      {overview && !selected && !editorMode && !consentEditing && !publicationAction && activationTarget === null && (
        <View style={styles.card}>
          <View style={styles.directoryToolbar}>
            <TextInput
              value={search}
              onChangeText={setSearch}
              placeholder="Search profiles..."
              placeholderTextColor={color.muted}
              accessibilityLabel="Search profiles"
              style={styles.directorySearch}
            />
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
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setSearch('');
                setFilter('all');
              }}
              style={{ padding: 8 }}
            >
              <Text style={styles.buttonText}>Reset</Text>
            </Pressable>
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

          {!compactDirectory && visibleProfiles.length > 0 && (
            <View style={styles.directoryHeader}>
              {[
                ['Profile', 1.4],
                ['Business', 1.4],
                ['Location', 1.2],
                ['Category', 1],
                ['Status', 0.8],
              ].map(([heading, flex]) => (
                <Text key={String(heading)}
                  style={[styles.directoryColumn, {
                    flex: Number(flex),
                  }]}>
                  {heading}
                </Text>
              ))}
              <View style={{ width: 24 }} />
            </View>
          )}

          {visibleProfiles.map(profile => (
            <Pressable
              key={profile.id}
              accessibilityRole="button"
              accessibilityLabel={`View ${profile.professional_name}`}
              disabled={busy}
              onPress={() => void openProfile(profile.id)}
              style={[
                styles.directoryRow,
                compactDirectory && styles.directoryRowCompact,
              ]}
            >
              <Text style={[styles.directoryCell, {
                flex: compactDirectory ? undefined : 1.4,
                fontWeight: '600',
              }]}>
                {profile.professional_name}
              </Text>
              <Text style={[styles.directoryCell, {
                flex: compactDirectory ? undefined : 1.4,
              }]}>
                {profile.business_name || '—'}
              </Text>
              <Text style={[styles.directoryCell, {
                flex: compactDirectory ? undefined : 1.2,
              }]}>
                {profile.city}, {profile.state}
              </Text>
              <Text style={[styles.directoryCell, {
                flex: compactDirectory ? undefined : 1,
                textTransform: 'capitalize',
              }]}>
                {profile.category}
              </Text>
              <Text style={[styles.directoryCell, {
                flex: compactDirectory ? undefined : 0.8,
                textTransform: 'capitalize',
                color: profile.publication_status === 'published'
                  ? color.primary : color.muted,
              }]}>
                ● {profile.publication_status}
              </Text>
              <Text style={styles.directoryChevron}>›</Text>
            </Pressable>
          ))}
        </View>
      )}

      {selected && !editorMode && activationTarget === null && (
        <View style={styles.card}>
          <View style={styles.profileDetailHeading}>
            <Pressable
            disabled={busy || consentEditing || publicationAction !== null}
            onPress={() => {
              setSelected(null);
              setConsent(null);
            }}
            accessibilityRole="button"
            accessibilityLabel="Back to profile directory"
            style={styles.profileBackButton}
          >
            <Text style={styles.profileBackIcon}>‹</Text>
          </Pressable>
            <View style={{ flex: 1 }}>
              <Text style={styles.profileDetailName}>
                {selected.professional_name}
              </Text>
              <Text style={[
                styles.profileHeaderStatus,
                selected.publication_status === 'published'
                  && styles.profilePositiveStatus,
              ]}>
                {selected.publication_status.charAt(0).toUpperCase()
                  + selected.publication_status.slice(1)}
              </Text>
            </View>
            {selected.publication_status !== 'archived' && !consentEditing && !publicationAction && (
            <Pressable
              disabled={busy}
              onPress={() => {
                setError(null);
                setMessage(null);
                setEditorMode('edit');
              }}
              style={styles.profileEditButton}
            >
              <Text style={styles.profileEditText}>Edit profile</Text>
            </Pressable>
          )}
          </View>


<View style={styles.profileTabs}>
  {(['overview', 'photos', 'publication'] as const).map(tab => (
    <Pressable
      key={tab}
      accessibilityRole="tab"
      accessibilityState={{
        selected: profileTab === tab,
        disabled: busy || consentEditing || publicationAction !== null,
      }}
      disabled={busy || consentEditing || publicationAction !== null}
      onPress={() => setProfileTab(tab)}
      style={[
        styles.profileTab,
        profileTab === tab && styles.profileTabActive,
      ]}
    >
      <Text style={[
        styles.profileTabText,
        profileTab === tab && styles.profileTabTextActive,
      ]}>
        {tab === 'overview' ? 'Overview' :
          tab === 'photos' ? 'Photos' : 'Publication'}
      </Text>
    </Pressable>
  ))}
</View>

{profileTab === 'overview' && (
  <View style={[
    styles.profileOverviewGrid,
    compactDirectory && { flexDirection: 'column' },
  ]}>
    <View style={styles.profileSummaryCard}>
      <Text style={styles.profileCardTitle}>
        Business information
      </Text>

      <Text style={styles.profileBusinessName}>
        {selected.business_name || 'No business name'}
      </Text>

      <Text style={styles.profileSecondaryText}>
        {selected.city}, {selected.state}
      </Text>

      <Text style={styles.profileSecondaryText}>
        {selected.category.charAt(0).toUpperCase()
          + selected.category.slice(1)}
        {' / '}
        {(selected.subcategory || '').replace(/_/g, ' ')
          .replace(/^./, value => value.toUpperCase())}
      </Text>

      <Text style={styles.profileDescription}>
        {selected.service_description}
      </Text>
    </View>

    <View style={styles.profileSummaryCard}>
      <Text style={styles.profileCardTitle}>
        Profile status
      </Text>

      <View style={styles.profileStatusRow}>
        <Text style={styles.profileSecondaryText}>
          Publication
        </Text>
        <Text style={[
          styles.profileStatusValue,
          selected.publication_status === 'published'
            && styles.profilePositiveStatus,
        ]}>
          {selected.publication_status.charAt(0).toUpperCase()
            + selected.publication_status.slice(1)}
        </Text>
      </View>

      <View style={styles.profileStatusRow}>
        <Text style={styles.profileSecondaryText}>
          Consent
        </Text>
        <Text style={[
          styles.profileStatusValue,
          consent?.public_display_consent === true
            && styles.profilePositiveStatus,
        ]}>
          {consent?.public_display_consent === true
            ? 'Authorized' : 'Not authorized'}
        </Text>
      </View>

      <View style={styles.profileSummaryDivider} />

      <Text style={styles.profileSecondaryText}>
        Profile photo: {{
          checking: 'Checking...',
          uploaded: 'Uploaded',
          missing: 'Not uploaded',
          unavailable: 'Unavailable',
        }[profileImageStatus?.profileId === selected.id
          ? profileImageStatus.status : 'unavailable']}
      </Text>
    </View>
  </View>
)}

<View style={[
  styles.profileTabPanel,
  profileTab !== 'photos' && { display: 'none' },
]}>
<CommunityProfileImage
            key={selected.id}
            profileId={selected.id}
            onStatusChanged={status => setProfileImageStatus({
              profileId: selected.id,
              status,
            })}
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
</View>

{profileTab === 'publication' && (
  <View style={styles.profileTabPanel}>
    <View style={[
      styles.profileSummaryCard,
      { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
    ]}>
      <View style={styles.profileStatusRow}>
        <Text style={styles.profileCardTitle}>
          Public-display consent
        </Text>
        <Text style={[
          styles.profileStatusValue,
          consent?.public_display_consent === true
            && styles.profilePositiveStatus,
        ]}>
          {consent?.public_display_consent === true
            ? 'Authorized' : 'Not authorized'}
        </Text>
      </View>

      {consent && (
        <>
          <View style={styles.profileStatusRow}>
            <Text style={styles.profileSecondaryText}>
              Consent recorded
            </Text>
            <Text style={styles.profileStatusValue}>
              {new Date(consent.consented_at).toLocaleDateString(
                'en-US',
                {
                  year: 'numeric',
                  month: 'long',
                  day: 'numeric',
                  timeZone: 'UTC',
                }
              )}
            </Text>
          </View>

          <View style={styles.profileSummaryDivider} />

          <Text style={styles.profileSecondaryText}>
            Authorization evidence
          </Text>
          <Text style={styles.profileDescription}>
            {consent.consent_record}
          </Text>
        </>
      )}

      {selected.publication_status !== 'archived'
        && !consentEditing && !publicationAction && (
        <View style={styles.publicationButtonEnd}>
          <Pressable
            disabled={busy}
            onPress={openConsentEditor}
            style={[
              styles.publicationButton,
              busy && { opacity: 0.5 },
            ]}
          >
            <Text style={styles.buttonText}>
              {consent
                ? 'Replace consent record'
                : 'Record consent'}
            </Text>
          </Pressable>
        </View>
      )}
    </View>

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



          {!consentEditing && !publicationAction && (
  <View style={[
      styles.profileSummaryCard,
      { flexGrow: 0, flexShrink: 0, flexBasis: 'auto' },
    ]}>
    <View style={styles.profileStatusRow}>
      <Text style={styles.profileCardTitle}>
        Publication controls
      </Text>
      <Text style={[
        styles.profileStatusValue,
        selected.publication_status === 'published'
          && styles.profilePositiveStatus,
      ]}>
        {'● '}
        {selected.publication_status.charAt(0).toUpperCase()
          + selected.publication_status.slice(1)}
      </Text>
    </View>

    {selected.publication_status === 'draft' && (
      <>
        <View style={styles.publicationActionRow}>
          <View style={styles.publicationActionInfo}>
            <Text style={styles.title}>Publish profile</Text>
            <Text style={styles.profileSecondaryText}>
              Make this profile eligible for public display
              when Community access is enabled.
            </Text>
          </View>

          <Pressable
            disabled={busy || consent?.public_display_consent !== true}
            onPress={() => {
              setError(null);
              setMessage(null);
              setPublicationAction('publish');
            }}
            style={[
              styles.profileEditButton,
              (busy || consent?.public_display_consent !== true)
                && { opacity: 0.5 },
            ]}
          >
            <Text style={styles.profileEditText}>Publish</Text>
          </Pressable>
        </View>

        {consent?.public_display_consent !== true && (
          <Text style={styles.profileSecondaryText}>
            Public-display consent is required before publishing.
          </Text>
        )}
      </>
    )}

    {selected.publication_status === 'published' && (
      <View style={styles.publicationActionRow}>
        <View style={styles.publicationActionInfo}>
          <Text style={styles.title}>Unpublish profile</Text>
          <Text style={styles.profileSecondaryText}>
            Remove the profile from public display
            and return it to draft.
          </Text>
        </View>

        <Pressable
          disabled={busy}
          onPress={() => {
            setError(null);
            setMessage(null);
            setPublicationAction('unpublish');
          }}
          style={[
            styles.publicationButton,
            busy && { opacity: 0.5 },
          ]}
        >
          <Text style={styles.buttonText}>Unpublish</Text>
        </Pressable>
      </View>
    )}

    {selected.publication_status !== 'archived' && (
      <>
        <View style={styles.profileSummaryDivider} />

        <View style={styles.publicationActionRow}>
          <View style={styles.publicationActionInfo}>
            <Text style={styles.title}>Archive profile</Text>
            <Text style={styles.profileSecondaryText}>
              Remove the profile from public display
              and make it read-only.
            </Text>
          </View>

          <Pressable
            disabled={busy}
            onPress={() => {
              setError(null);
              setMessage(null);
              setPublicationAction('archive');
            }}
            style={[
              styles.publicationButton,
              styles.publicationDangerButton,
              busy && { opacity: 0.5 },
            ]}
          >
            <Text style={styles.activationDanger}>
              Archive
            </Text>
          </Pressable>
        </View>
      </>
    )}

    {selected.publication_status === 'archived' && (
      <Text style={styles.profileSecondaryText}>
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
  </View>
)}
</View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  publicationActionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
  },
  publicationActionInfo: {
    flexGrow: 1,
    flexBasis: 220,
    gap: 4,
  },
  publicationButtonEnd: {
    alignItems: 'flex-end',
    marginTop: 4,
  },
  publicationButton: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
    alignItems: 'center',
  },
  publicationDangerButton: {
    borderColor: color.danger,
  },

  profileHeaderStatus: {
    color: color.muted,
    fontSize: 14,
    marginTop: 4,
    fontWeight: '500',
  },
  profilePositiveStatus: {
    color: color.primary,
  },
  profileCardTitle: {
    color: color.text,
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 4,
  },
  profileBusinessName: {
    color: color.text,
    fontSize: 16,
    fontWeight: '500',
  },
  profileSecondaryText: {
    color: color.muted,
    fontSize: 14,
    lineHeight: 21,
  },
  profileDescription: {
    color: color.text,
    fontSize: 15,
    lineHeight: 23,
    marginTop: 4,
  },
  profileStatusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 8,
  },
  profileStatusValue: {
    color: color.text,
    fontSize: 14,
    fontWeight: '500',
  },
  profileSummaryDivider: {
    height: 1,
    backgroundColor: color.border,
    marginVertical: 8,
  },

  profileEditButton: {
    backgroundColor: color.primary,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 8,
  },
  profileEditText: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  profileTabs: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderColor: color.border,
    marginTop: 12,
    marginBottom: 14,
    gap: 8,
  },
  profileTab: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  profileTabActive: {
    borderBottomColor: color.primary,
  },
  profileTabText: {
    color: color.muted,
    fontWeight: '500',
  },
  profileTabTextActive: {
    color: color.primary,
    fontWeight: '700',
  },
  profileOverviewGrid: {
    flexDirection: 'row',
    gap: 12,
  },
  profileSummaryCard: {
    flex: 1,
    minWidth: 0,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 10,
    padding: 20,
    gap: 12,
  },
  profileTabPanel: {
    gap: 10,
  },

  profileDetailHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 8,
  },
  profileBackButton: {
    width: 40,
    height: 40,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileBackIcon: {
    color: color.primary,
    fontSize: 28,
    fontWeight: '600',
  },
  profileDetailName: {
    color: color.text,
    fontSize: 22,
    fontWeight: '700',
  },

  activationHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 12,
  },
  activationStatus: {
    fontSize: 13,
    fontWeight: '600',
    marginTop: 4,
  },
  activationDanger: {
    color: color.danger,
    fontWeight: '600',
  },
  directoryToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 6,
    marginBottom: 8,
  },
  directorySearch: {
    flexGrow: 1,
    flexBasis: 180,
    minHeight: 38,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 8,
    paddingHorizontal: 10,
    color: color.text,
    fontSize: 13,
  },
  directoryHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    paddingHorizontal: 10,
    paddingVertical: 10,
    marginTop: 10,
    gap: 10,
  },
  directoryColumn: {
    color: color.muted,
    fontSize: 12,
    fontWeight: '600',
  },
  directoryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: 10,
    paddingVertical: 10,
    gap: 10,
    borderBottomWidth: 1,
    borderColor: color.border,
  },
  directoryRowCompact: {
    flexDirection: 'column',
    alignItems: 'flex-start',
    gap: 5,
  },
  directoryCell: {
    color: color.text,
    fontSize: 13,
    minWidth: 0,
  },
  directoryChevron: {
    width: 24,
    textAlign: 'right',
    fontSize: 22,
    color: color.muted,
  },

  managementHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 12,
  },
  managementTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: color.text,
    flexGrow: 1,
  },
  managementActions: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  managementRefresh: {
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 20,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  managementCreate: {
    backgroundColor: color.primary,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 10,
  },
  managementCreateText: {
    color: '#FFFFFF',
    fontWeight: '600',
  },
  managementMetrics: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginTop: 16,
  },
  managementMetric: {
    flexGrow: 1,
    flexBasis: 140,
    borderWidth: 1,
    borderColor: color.border,
    borderRadius: 10,
    padding: 12,
    gap: 4,
    backgroundColor: color.surface,
  },
  managementMetricLabel: {
    fontSize: 14,
    color: color.muted,
  },

  container: { marginTop: 0 },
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
