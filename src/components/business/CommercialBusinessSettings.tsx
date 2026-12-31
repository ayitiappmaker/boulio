import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useLanguage } from '@/lib/i18n';
import { CommercialStoreSettings } from './CommercialStoreSettings';
import { CommercialOwnerPricing } from './CommercialOwnerPricing';
import { CommercialAgentWholesalePricing } from './CommercialAgentWholesalePricing';
import { CommercialAgentRetailPricing } from './CommercialAgentRetailPricing';
import { CommercialExchangeRates } from './CommercialExchangeRates';
import { CommercialAgentProfitVisibility } from './CommercialAgentProfitVisibility';
import { sendPasswordResetEmail } from '@/lib/auth';
import { saveCommercialRecoveryIntent } from '@/lib/commercialAuthIntent';
import { getCommercialBusinessProfile, updateCommercialBusinessProfile, validateBusinessProfile, type CommercialBusinessProfile } from '@/lib/commercialBusinessProfile';
import { BusinessColors as C, BusinessFonts as F, BusinessStyles } from './businessTheme';

const translations = {
  en: { title: 'Business settings', business: 'Business information', name: 'Business name', contactEmail: 'Business contact email', phone: 'Business contact phone', account: 'Account information', type: 'Account type', status: 'Account status', role: 'Your role', loginEmail: 'Verified login email', security: 'Account security', password: 'Send password reset email', securityHelp: 'A reset link will be sent to your verified login email.', save: 'Save changes', saving: 'Saving…', saved: 'Business information saved.', invalid: 'Enter a business name and a valid contact email. Phone numbers may be up to 40 characters.', loadError: 'Business settings could not be loaded.', saveError: 'Changes could not be saved. Please retry.', resetSent: 'Password reset instructions were sent.', resetError: 'Password reset could not be sent.', retry: 'Retry', reseller: 'Reseller', operator: 'Operator', active: 'Active', owner: 'Owner' },
  ht: { title: 'Paramèt biznis', business: 'Enfòmasyon biznis', name: 'Non biznis', contactEmail: 'Imèl kontak biznis', phone: 'Telefòn kontak biznis', account: 'Enfòmasyon kont', type: 'Kalite kont', status: 'Estati kont', role: 'Wòl ou', loginEmail: 'Imèl koneksyon verifye', security: 'Sekirite kont', password: 'Voye imèl pou reyajiste modpas', securityHelp: 'N ap voye yon lyen nan imèl koneksyon verifye ou.', save: 'Anrejistre chanjman', saving: 'Ap anrejistre…', saved: 'Enfòmasyon biznis la anrejistre.', invalid: 'Antre non biznis ak yon imèl kontak ki valab. Telefòn lan ka gen jiska 40 karaktè.', loadError: 'Pa kapab chaje paramèt biznis yo.', saveError: 'Pa kapab anrejistre chanjman yo. Eseye ankò.', resetSent: 'Enstriksyon pou reyajiste modpas la voye.', resetError: 'Pa kapab voye imèl reyajisteman an.', retry: 'Eseye ankò', reseller: 'Revandè', operator: 'Operatè', active: 'Aktif', owner: 'Pwopriyetè' },
  fr: { title: 'Paramètres entreprise', business: 'Informations entreprise', name: 'Nom de l’entreprise', contactEmail: 'E-mail de contact', phone: 'Téléphone de contact', account: 'Informations du compte', type: 'Type de compte', status: 'Statut du compte', role: 'Votre rôle', loginEmail: 'E-mail de connexion vérifié', security: 'Sécurité du compte', password: 'Envoyer un e-mail de réinitialisation', securityHelp: 'Un lien sera envoyé à votre e-mail de connexion vérifié.', save: 'Enregistrer', saving: 'Enregistrement…', saved: 'Informations enregistrées.', invalid: 'Saisissez un nom et un e-mail de contact valides. Le téléphone est limité à 40 caractères.', loadError: 'Impossible de charger les paramètres.', saveError: 'Impossible d’enregistrer. Réessayez.', resetSent: 'Instructions de réinitialisation envoyées.', resetError: 'Impossible d’envoyer le message.', retry: 'Réessayer', reseller: 'Revendeur', operator: 'Opérateur', active: 'Actif', owner: 'Propriétaire' },
  es: { title: 'Configuración del negocio', business: 'Información del negocio', name: 'Nombre del negocio', contactEmail: 'Correo de contacto', phone: 'Teléfono de contacto', account: 'Información de la cuenta', type: 'Tipo de cuenta', status: 'Estado', role: 'Tu rol', loginEmail: 'Correo de acceso verificado', security: 'Seguridad de la cuenta', password: 'Enviar correo para restablecer contraseña', securityHelp: 'Se enviará un enlace a tu correo de acceso verificado.', save: 'Guardar cambios', saving: 'Guardando…', saved: 'Información guardada.', invalid: 'Introduce un nombre y correo válidos. El teléfono admite hasta 40 caracteres.', loadError: 'No se pudo cargar la configuración.', saveError: 'No se pudieron guardar los cambios.', resetSent: 'Se enviaron las instrucciones.', resetError: 'No se pudo enviar el correo.', retry: 'Reintentar', reseller: 'Revendedor', operator: 'Operador', active: 'Activo', owner: 'Propietario' },
  pt: { title: 'Configurações da empresa', business: 'Informações da empresa', name: 'Nome da empresa', contactEmail: 'E-mail de contato', phone: 'Telefone de contato', account: 'Informações da conta', type: 'Tipo de conta', status: 'Status', role: 'Sua função', loginEmail: 'E-mail de acesso verificado', security: 'Segurança da conta', password: 'Enviar e-mail de redefinição de senha', securityHelp: 'Um link será enviado ao seu e-mail de acesso verificado.', save: 'Salvar alterações', saving: 'Salvando…', saved: 'Informações salvas.', invalid: 'Informe um nome e e-mail válidos. O telefone pode ter até 40 caracteres.', loadError: 'Não foi possível carregar as configurações.', saveError: 'Não foi possível salvar. Tente novamente.', resetSent: 'Instruções enviadas.', resetError: 'Não foi possível enviar o e-mail.', retry: 'Tentar novamente', reseller: 'Revendedor', operator: 'Operadora', active: 'Ativo', owner: 'Proprietário' },
};

export function CommercialBusinessSettings({ accountId, onSaved }: { accountId: string; onSaved: (businessName: string) => void }) {
  const language = useLanguage();
  const d = translations[language as keyof typeof translations] ?? translations.ht;
  const [section, setSection] = useState<'general' | 'pricing' | 'agentWholesale' | 'agentRetail' | 'exchangeRates' | 'store'>('general');
  const [profile, setProfile] = useState<CommercialBusinessProfile | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');

  const load = useCallback(async () => {
    setLoading(true); setError('');
    try {
      const result = await getCommercialBusinessProfile(accountId);
      setProfile(result); setName(result.business_name); setEmail(result.contact_email); setPhone(result.contact_phone ?? '');
    } catch { setProfile(null); setError(d.loadError); }
    finally { setLoading(false); }
  }, [accountId, d.loadError]);
  useEffect(() => { void load(); }, [load]);

  const save = async () => {
    if (saving || !profile) return;
    setError(''); setMessage('');
    let valid;
    try { valid = validateBusinessProfile({ business_name: name, contact_email: email, contact_phone: phone }); }
    catch { setError(d.invalid); return; }
    setSaving(true);
    try {
      const updated = await updateCommercialBusinessProfile(accountId, valid);
      setProfile(updated); setName(updated.business_name); setEmail(updated.contact_email); setPhone(updated.contact_phone ?? '');
      onSaved(updated.business_name); setMessage(d.saved);
    } catch { setError(d.saveError); }
    finally { setSaving(false); }
  };

  const resetPassword = async () => {
    if (!profile || resetting) return;
    setError(''); setMessage(''); setResetting(true);
    try {
      await saveCommercialRecoveryIntent(profile.owner_email);
      await sendPasswordResetEmail(profile.owner_email);
      setMessage(d.resetSent);
    } catch { setError(d.resetError); }
    finally { setResetting(false); }
  };

  const sectionLabels = {
    en: { general: 'General', pricing: 'Pricing & Profit', agentWholesale: 'Agent Wholesale', agentRetail: 'Agent Retail', exchangeRates: 'Exchange Rates', store: 'Store' },
    ht: { general: 'Jeneral', pricing: 'Pri ak pwofi', agentWholesale: 'Pri an gwo pou ajan', agentRetail: 'Pri vant ajan', exchangeRates: 'To echanj', store: 'Boutik' },
    fr: { general: 'Général', pricing: 'Prix et bénéfices', agentWholesale: 'Prix de gros agents', agentRetail: 'Prix de vente agents', exchangeRates: 'Taux de change', store: 'Boutique' },
    es: { general: 'General', pricing: 'Precios y ganancias', agentWholesale: 'Precios mayoristas', agentRetail: 'Precios de venta', exchangeRates: 'Tipos de cambio', store: 'Tienda' },
    pt: { general: 'Geral', pricing: 'Preços e lucros', agentWholesale: 'Preços de atacado', agentRetail: 'Preços de venda', exchangeRates: 'Taxas de câmbio', store: 'Loja' }
  };

  const labels = sectionLabels[
    language as keyof typeof sectionLabels
  ] ?? sectionLabels.ht;

  return <View style={styles.container}>
    <Text style={styles.title}>{d.title}</Text>

    <View style={styles.tabs}>
      {(['general', 'pricing', 'agentWholesale', 'agentRetail', 'exchangeRates', 'store'] as const)
        .filter(item =>
          (item !== 'store' && item !== 'exchangeRates' && item !== 'agentWholesale' && item !== 'agentRetail') ||
          profile?.account_type === 'operator' && (item !== 'store' || Platform.OS === 'web')
        )
        .map(item => (
        <Pressable
          key={item}
          accessibilityRole="tab"
          accessibilityState={{ selected: section === item }}
          disabled={saving || resetting}
          onPress={() => setSection(item)}
          style={[
            styles.tab,
            section === item && styles.activeTab
          ]}
        >
          <Text style={[
            styles.tabText,
            section === item && styles.activeTabText
          ]}>
            {labels[item]}
          </Text>
        </Pressable>
      ))}
    </View>

    {section === 'store' && Platform.OS === 'web' && profile?.account_type === 'operator' ? (
      <CommercialStoreSettings accountId={accountId} businessName={profile.business_name} />
    ) : section === 'exchangeRates' && profile?.account_type === 'operator' ? (
      <CommercialExchangeRates key={accountId} accountId={accountId} />
    ) : section === 'agentWholesale' && profile?.account_type === 'operator' ? (
      <CommercialAgentWholesalePricing key={accountId} accountId={accountId} />
    ) : section === 'agentRetail' && profile?.account_type === 'operator' ? (
      <CommercialAgentRetailPricing key={accountId} accountId={accountId} />
    ) : section === 'pricing' ? (
      <>
        {profile?.account_type === 'operator' && (
          <CommercialAgentProfitVisibility
            key={`visibility-${accountId}`}
            accountId={accountId}
          />
        )}

        <CommercialOwnerPricing
          key={accountId}
          accountId={accountId}
        />
      </>
    ) : <>
    {loading ? <ActivityIndicator color={C.primary} /> : null}
    {!loading && !profile ? <View style={styles.section}><Text accessibilityRole="alert" style={styles.error}>{error || d.loadError}</Text><Pressable onPress={() => void load()} accessibilityRole="button" style={BusinessStyles.primaryButton}><Text style={BusinessStyles.primaryButtonText}>{d.retry}</Text></Pressable></View> : null}
    {!loading && profile ? <>
      <View style={styles.section}>
        <Text style={styles.heading}>{d.business}</Text>
        {([[d.name, name, setName, 'default'], [d.contactEmail, email, setEmail, 'email-address'], [d.phone, phone, setPhone, 'phone-pad']] as const).map(([label, value, setter, keyboard]) => <View key={label} style={styles.field}>
          <Text style={styles.label}>{label}</Text>
          <TextInput accessibilityLabel={label} value={value} onChangeText={setter} editable={!saving} keyboardType={keyboard} autoCapitalize={keyboard === 'email-address' ? 'none' : 'sentences'} style={BusinessStyles.input} />
        </View>)}
        <Pressable onPress={() => void save()} disabled={saving} accessibilityRole="button" style={[BusinessStyles.primaryButton, saving && styles.disabled]}><Text style={BusinessStyles.primaryButtonText}>{saving ? d.saving : d.save}</Text></Pressable>
      </View>
      <View style={styles.section}>
        <Text style={styles.heading}>{d.account}</Text>
        {[[d.type, profile.account_type === 'retailer' ? d.reseller : d.operator], [d.status, d.active], [d.role, d.owner], [d.loginEmail, profile.owner_email]].map(([label, value]) => <View key={label} style={styles.readRow}><Text style={styles.label}>{label}</Text><Text style={styles.value}>{value}</Text></View>)}
      </View>
      <View style={styles.section}>
        <Text style={styles.heading}>{d.security}</Text>
        <Text style={styles.muted}>{d.securityHelp}</Text>
        <Pressable onPress={() => void resetPassword()} disabled={resetting} accessibilityRole="button" style={[BusinessStyles.secondaryButton, resetting && styles.disabled]}><Text style={BusinessStyles.secondaryButtonText}>{d.password}</Text></Pressable>
      </View>
      {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
      {!!message && <Text accessibilityRole="alert" style={styles.success}>{message}</Text>}
    </> : null}
    </>}
  </View>;
}

const styles = StyleSheet.create({
  tabs: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8
  },
  tab: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: C.border,
    backgroundColor: C.white
  },
  activeTab: {
    backgroundColor: C.primary,
    borderColor: C.primary
  },
  tabText: {
    color: C.ink,
    fontFamily: F.medium,
    fontSize: 14
  },
  activeTabText: {
    color: C.white
  },
  container: { flex: 1, paddingVertical: 24, gap: 18 },
  title: { color: C.ink, fontFamily: F.semiBold, fontSize: 28 },
  section: { backgroundColor: C.white, borderWidth: 1, borderColor: C.border, borderRadius: 16, padding: 20, gap: 16 },
  heading: { color: C.ink, fontFamily: F.semiBold, fontSize: 20 },
  field: { gap: 7 }, label: { color: C.muted, fontFamily: F.medium, fontSize: 14 },
  readRow: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8, borderBottomWidth: 1, borderBottomColor: C.border, paddingBottom: 10 },
  value: { color: C.ink, fontFamily: F.medium, fontSize: 15 },
  muted: { color: C.muted, fontFamily: F.regular, fontSize: 14 },
  error: { color: C.danger, fontFamily: F.medium }, success: { color: C.primary, fontFamily: F.medium }, disabled: { opacity: 0.5 },
});
